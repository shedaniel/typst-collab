/// <reference lib="webworker" />
import { createTypstCompiler, FetchPackageRegistry, MemoryAccessModel, initOptions, type TypstCompiler } from "@myriaddreamin/typst.ts";
import type { IncrementalServer } from "@myriaddreamin/typst.ts/compiler";
import compilerWasm from "@myriaddreamin/typst-ts-web-compiler/wasm?url";
import type { AssetRef, FromWorker, ToWorker } from "./protocol";
import type { BootEvent, StepError } from "./bootProgress";
import { normalizeDiagnostic, type RawDiagnostic } from "./diagnostics";
import { explainFileErrors } from "./fileErrors";
import { parseProbe, parseRegions, probeSource, PROBE_LABEL, PROBE_PATH } from "./overlays/geometry";
import { isFatalWasmError, WasmTrace } from "./recovery";

declare const self: DedicatedWorkerGlobalScope;
const post = (m: FromWorker, transfer: Transferable[] = []) => self.postMessage(m, transfer);

/**
 * Every call into the compiler wasm goes through `trace.run` (strictly one at a time; the message chain below
 * guarantees it, the trace proves it). Once a call failed in a way that leaves the instance poisoned, the worker
 * refuses all further work and reports `fatal`, and the engine replaces it.
 */
const trace = new WasmTrace(50);
let poisoned: string | null = null;

/**
 * `@preview` packages come through the server's caching proxy, never packages.typst.org directly. The registry is
 * called synchronously from inside a compile: an exception here (a sync XHR network error, a corrupt archive) would
 * unwind through Rust frames and leave the compiler's borrow flags set forever, so it must never throw.
 */
class ServerPackageRegistry extends FetchPackageRegistry {
  override resolvePath(spec: { name: string; version: string }) {
    return `${self.location.origin}/api/packages/preview/${spec.name}-${spec.version}.tar.gz`;
  }
  override resolve(spec: Parameters<FetchPackageRegistry["resolve"]>[0], ctx: Parameters<FetchPackageRegistry["resolve"]>[1]) {
    return trace.callback(`package ${spec.name}:${spec.version}`, () => super.resolve(spec, ctx), undefined);
  }
}

/** Runs one call into the compiler; a poisoning failure marks the worker dead. */
async function wasm<T>(op: string, fn: () => T | Promise<T>): Promise<T> {
  if (poisoned) throw new Error(poisoned);
  try {
    return await trace.run(op, fn);
  } catch (e) {
    if (isFatalWasmError(e)) {
      poisoned = `${op}: ${reason(e)}`;
      wlog(`FATAL in ${op}: ${reason(e)}`);
    }
    throw e;
  }
}

const enc = new TextEncoder();
const text = new Map<string, string>();
const assets = new Map<string, { hash: string; bytes: Uint8Array | null }>();
const blobCache = new Map<string, Uint8Array>(); // by content hash
let fontRefs: AssetRef[] = [];
let knownPaths = new Set<string>();
let compiler: TypstCompiler | null = null;
let server: IncrementalServer | null = null;
let releaseServer: (() => void) | null = null;
let freshServer = true;
let bootToken = 0;

const abs = (p: string) => "/" + p;

const FONT_CACHE = "typst-collab-fonts-v1";
const IDLE_ABORT_MS = 60_000;

/* ----------------------------------------------------------- boot reporting */

const emit = (ev: BootEvent) => post({ t: "boot", ev });
const wlog = (line: string) => {
  console.debug("[typst worker]", line);
  post({ t: "log", line: `${new Date().toISOString().slice(11, 23)} ${line}` });
};
const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));
const path = (url: string) => { try { const u = new URL(url, self.location.origin); return u.pathname + u.search; } catch { return url; } };

/** Throttled progress: at most ~8 events a second per source. */
function throttled(fn: () => void, ms = 120) {
  let last = 0, timer: ReturnType<typeof setTimeout> | null = null;
  const run = () => { last = Date.now(); timer = null; fn(); };
  const tick = () => { if (Date.now() - last >= ms) run(); else if (!timer) timer = setTimeout(run, ms); };
  tick.flush = () => { if (timer) clearTimeout(timer); run(); };
  return tick;
}

class FetchProblem extends Error {
  constructor(message: string, readonly url: string, readonly status?: number, readonly received?: number) { super(message); }
}

/** Streams a response body into one buffer, reporting bytes; aborts when no data arrives for IDLE_ABORT_MS. */
async function readBytes(url: string, onBytes: (n: number) => void): Promise<Uint8Array> {
  const ctl = new AbortController();
  let idle = setTimeout(() => ctl.abort(), IDLE_ABORT_MS);
  const bump = () => { clearTimeout(idle); idle = setTimeout(() => ctl.abort(), IDLE_ABORT_MS); };
  let received = 0;
  try {
    let res: Response | undefined;
    // 429 / 503 `busy` on a download: wait what the server asked (up to a minute, twice), with a countdown on the page, then try again
    for (let attempt = 0; ; attempt++) {
      try { res = await fetch(url, { signal: ctl.signal }); }
      catch (e) { throw new FetchProblem(ctl.signal.aborted ? `no response for ${IDLE_ABORT_MS / 1000} s` : `network error: ${reason(e)}`, path(url), undefined, 0); }
      const wait = Number(res.headers.get("retry-after"));
      if ((res.status === 429 || res.status === 503) && attempt < 2 && wait > 0 && wait <= 60) {
        clearTimeout(idle); post({ t: "ratelimit", wait }); wlog(`${path(url)}: HTTP ${res.status}, waiting ${wait} s`);
        await new Promise((r) => setTimeout(r, wait * 1000));
        bump(); continue;
      }
      break;
    }
    if (!res.ok) throw new FetchProblem(`HTTP ${res.status} ${res.statusText}`.trim(), path(url), res.status, 0);
    if (!res.body) { const buf = new Uint8Array(await res.arrayBuffer()); onBytes(buf.length); return buf; }
    const chunks: Uint8Array[] = [];
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read().catch((e) => { throw new FetchProblem(ctl.signal.aborted ? `no data for ${IDLE_ABORT_MS / 1000} s` : `connection dropped: ${reason(e)}`, path(url), res.status, received); });
      if (done) break;
      bump();
      chunks.push(value);
      received += value.length;
      onBytes(value.length);
    }
    const out = new Uint8Array(received);
    let off = 0;
    for (const c of chunks) { out.set(c, off); off += c.length; }
    return out;
  } finally { clearTimeout(idle); }
}

/* --------------------------------------------------------------- compiler wasm */

let modulePromise: Promise<WebAssembly.Module> | null = null;

/** Downloads (cacheable: it is a hashed static asset) and compiles the compiler once per worker, reporting progress. */
function compilerModule(): Promise<WebAssembly.Module> {
  // the page downloads the compiler once for all workers and hands it over; a worker the page did not announce it to downloads it itself
  if (pageModule) return pageModule.promise;
  return (modulePromise ??= loadCompilerModule().catch((e) => { modulePromise = null; throw e; }));
}

let pageModule: { promise: Promise<WebAssembly.Module>; resolve(m: WebAssembly.Module): void; reject(e: Error): void } | null = null;
function expectModuleFromPage() {
  if (pageModule) return;
  let resolve!: (m: WebAssembly.Module) => void, reject!: (e: Error) => void;
  const promise = new Promise<WebAssembly.Module>((a, b) => { resolve = a; reject = b; });
  promise.catch(() => undefined); // reported by the page (the boot panel); nothing here may become an unhandled rejection
  pageModule = { promise, resolve, reject };
}

async function loadCompilerModule(): Promise<WebAssembly.Module> {
  const url = new URL(compilerWasm, self.location.origin).href;
  const shown = path(url);
  const t0 = Date.now();
  emit({ t: "start", step: "compiler", at: t0, total: __COMPILER_WASM_BYTES__ || null });
  wlog(`compiler: GET ${shown}`);
  const fail = (error: StepError): never => { emit({ t: "fail", step: "compiler", at: Date.now(), error }); wlog(`compiler: FAILED ${error.reason}`); throw new Error(error.reason); };
  let res: Response;
  try { res = await fetch(url); } catch (e) { return fail({ reason: `Network error: ${reason(e)}`, url: shown, received: 0 }); }
  const type = res.headers.get("content-type") ?? "";
  wlog(`compiler: HTTP ${res.status} content-type=${type || "(none)"} content-length=${res.headers.get("content-length") ?? "(none)"} encoding=${res.headers.get("content-encoding") ?? "(none)"}`);
  if (!res.ok) return fail({ reason: `HTTP ${res.status} ${res.statusText}`.trim(), url: shown, status: res.status, received: 0 });
  if (/text\/html/i.test(type)) return fail({ reason: "Got an HTML page instead of the compiler (a proxy error page, or the app's fallback route)", url: shown, status: res.status, received: 0 });
  if (type && !/application\/wasm/i.test(type)) wlog(`compiler: warning, content-type is not application/wasm (${type}); the server should send it`);
  const len = Number(res.headers.get("content-length")) || 0;
  // a compressed response reports its compressed length while the stream is decoded: trust the known size instead
  const total = res.headers.get("content-encoding") ? __COMPILER_WASM_BYTES__ || null : len || __COMPILER_WASM_BYTES__ || null;
  let received = 0, first = true, notWasm: string | null = null;
  const report = throttled(() => emit({ t: "progress", step: "compiler", at: Date.now(), received, total }));
  if (!res.body) return fail({ reason: "The response has no body", url: shown, status: res.status, received: 0 });
  const counted = res.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, ctl) {
      if (first) {
        first = false;
        const magic = chunk[0] === 0 && chunk[1] === 0x61 && chunk[2] === 0x73 && chunk[3] === 0x6d;
        if (!magic) { notWasm = chunk[0] === 0x3c ? "Got an HTML page instead of the compiler (a proxy error page, or the app's fallback route)" : "The file is not WebAssembly (bad magic number)"; ctl.error(new Error(notWasm)); return; }
      }
      received += chunk.length;
      report();
      ctl.enqueue(chunk);
    },
  }));
  let module: WebAssembly.Module;
  try {
    module = await WebAssembly.compileStreaming(new Response(counted, { headers: { "content-type": "application/wasm" } }));
  } catch (e) {
    return fail({ reason: notWasm ?? (received < (total ?? 1) * 0.99 && received > 0 ? `Download interrupted: ${reason(e)}` : `WebAssembly could not be compiled: ${reason(e)}`), url: shown, status: res.status, received });
  }
  report.flush();
  emit({ t: "done", step: "compiler", at: Date.now(), note: `${(received / 1048576).toFixed(1)} MB in ${((Date.now() - t0) / 1000).toFixed(1)} s` });
  wlog(`compiler: ready, ${received} bytes in ${Date.now() - t0} ms`);
  return module;
}

/* ----------------------------------------------------------------------- fonts */

const fontMem = new Map<string, Uint8Array>(); // when Cache Storage is unavailable (plain-http origins)

/** Font bytes come from memory/Cache Storage when we have fetched them before (keyed by file + size or content hash). */
async function fontBytes(ref: AssetRef, onBytes: (n: number) => void): Promise<Uint8Array | null> {
  const mem = fontMem.get(ref.hash);
  if (mem) { onBytes(mem.length); return mem; }
  const key = new Request(`${self.location.origin}/__font-cache/${encodeURIComponent(ref.hash)}`);
  let cache: Cache | null = null;
  try {
    cache = typeof caches === "undefined" ? null : await caches.open(FONT_CACHE);
    const hit = await cache?.match(key);
    if (hit) { const b = new Uint8Array(await hit.arrayBuffer()); fontMem.set(ref.hash, b); onBytes(b.length); return b; }
  } catch { cache = null; }
  let pending = fontInflight.get(ref.hash);
  if (pending) { const b = await pending; onBytes(b.length); return b; } // someone else is already fetching it
  pending = readBytes(ref.url, onBytes); // throws FetchProblem
  fontInflight.set(ref.hash, pending);
  let bytes: Uint8Array;
  try { bytes = await pending; } finally { fontInflight.delete(ref.hash); }
  fontMem.set(ref.hash, bytes);
  try { await cache?.put(key, new Response(bytes as BufferSource)); } catch { /* quota or unsupported */ }
  return bytes;
}

const fontInflight = new Map<string, Promise<Uint8Array>>();

let fontsReported = false;
let fontNote = "";

/** Loads a set of fonts with progress; one that cannot be fetched is skipped (the document still compiles). */
async function loadFonts(refs: AssetRef[]): Promise<Uint8Array[]> {
  const report = !fontsReported && refs.length > 0;
  if (report) fontsReported = true;
  const total = refs.reduce((n, r) => n + (r.size ?? 0), 0);
  let received = 0, done = 0, failed = 0;
  const problems: string[] = [];
  const t0 = Date.now();
  const files = () => ({ done, total: refs.length, failed });
  const tick = throttled(() => report && emit({ t: "progress", step: "fonts", at: Date.now(), received, total: total || null, files: files() }));
  if (report) emit({ t: "start", step: "fonts", at: t0, total: total || null, files: { total: refs.length } });
  wlog(`fonts: ${refs.length} files${total ? `, ${(total / 1048576).toFixed(1)} MB` : ""}`);
  const out = await Promise.all(refs.map(async (ref) => {
    try {
      const b = await fontBytes(ref, (n) => { received += n; tick(); });
      done++; tick();
      return b;
    } catch (e) {
      failed++;
      const p = e instanceof FetchProblem ? `${e.url}: ${e.message}` : `${path(ref.url)}: ${reason(e)}`;
      problems.push(p);
      wlog(`fonts: FAILED ${p}`);
      tick();
      return null;
    }
  }));
  tick.flush();
  if (report) emit({ t: "done", step: "fonts", at: Date.now(), note: [fontNote, failed ? `${failed} of ${refs.length} unavailable: ${problems.slice(0, 3).join("; ")}` : `${refs.length} files in ${((Date.now() - t0) / 1000).toFixed(1)} s`].filter(Boolean).join(" · ") });
  return out.filter((b): b is Uint8Array => !!b);
}

let serverDone: Promise<void> | null = null;

/** Frees the previous compiler (after its incremental server): a font change must not leak a whole compiler + fonts. */
async function disposeCompiler() {
  const old = compiler;
  compiler = null;
  releaseServer?.();
  releaseServer = null;
  server = null;
  await serverDone?.catch(() => undefined); // its `finally` frees the incremental server
  serverDone = null;
  const raw = (old as unknown as { compiler?: { free(): void } } | null)?.compiler;
  if (raw) await wasm("compiler.free", () => raw.free());
}

async function boot(why: "start" | "fonts") {
  const token = ++bootToken;
  post({ t: "booting", reason: why });
  await disposeCompiler();
  const [module, fontData] = await Promise.all([compilerModule(), loadFonts(fontRefs)]);
  const c = createTypstCompiler();
  const am = new MemoryAccessModel();
  const t0 = Date.now();
  try {
    await wasm("compiler.init", () => c.init({
      getModule: () => ({ module_or_path: module }) as unknown as string,
      beforeBuild: [
        initOptions.loadFonts(fontData, { assets: false }),
        initOptions.withAccessModel(am),
        initOptions.withPackageRegistry(new ServerPackageRegistry(am)),
      ],
    }));
  } catch (e) {
    emit({ t: "fail", step: "compiler", at: Date.now(), error: { reason: `The compiler could not start: ${reason(e)}` } });
    throw e;
  }
  wlog(`compiler: initialised in ${Date.now() - t0} ms with ${fontData.length} fonts`);
  if (token !== bootToken) return;
  compiler = c;
  freshServer = true;
  await wasm("incr_server.create", () => new Promise<void>((ready) => {
    serverDone = c.withIncrementalServer((s) => new Promise<void>((release) => { server = s; releaseServer = release; ready(); }));
  }));
  await wasm("map.all", () => {
    for (const [p, t] of text) c.mapShadow(abs(p), enc.encode(t));
    for (const [p, a] of assets) if (a.bytes) c.mapShadow(abs(p), a.bytes);
  });
}

/**
 * Whether a font set needs a new compiler. Fonts are only ever added: when the sources stop needing a big pack font
 * (CJK, emoji) it stays loaded, so typing and deleting one character does not reboot the compiler twice. A removed
 * project font does need a reboot (it must stop being used).
 */
let loadedFonts = new Set<string>();
function fontsChange(next: AssetRef[]): AssetRef[] | null {
  const want = new Set(next.map((f) => f.hash));
  const missing = next.some((f) => !loadedFonts.has(f.hash));
  const droppedProject = [...loadedFonts].some((h) => !h.startsWith("pack:") && !want.has(h));
  if (!missing && !droppedProject && compiler) return null;
  // keep the pack fonts that are loaded already, take the project fonts as given now
  const keep = fontRefs.filter((f) => f.hash.startsWith("pack:") && !want.has(f.hash));
  return [...next, ...keep];
}

let assetsReported = false;
/** Assets refused with 401/403 (an ended session, no access): not "missing from storage". */
const denied = new Set<string>();

async function sync(m: Extract<ToWorker, { t: "sync" }>) {
  if (m.paths) knownPaths = new Set(m.paths);
  const fonts = fontsChange(m.fonts);
  if (fonts) {
    const why = compiler ? "fonts" : "start";
    fontRefs = fonts;
    loadedFonts = new Set(fonts.map((f) => f.hash));
    trace.note(`boot (${why}): ${fonts.length} fonts`);
    await boot(why);
  }
  const c = compiler!;
  await wasm("map.sync", () => {
    for (const p of m.removeText) { text.delete(p); c.unmapShadow(abs(p)); }
    for (const [p, t] of Object.entries(m.text)) { text.set(p, t); c.mapShadow(abs(p), enc.encode(t)); }
    for (const p of m.removeAssets) { assets.delete(p); c.unmapShadow(abs(p)); }
  });
  const entries = Object.entries(m.assets);
  const report = !assetsReported;
  assetsReported = true;
  let done = 0, failed = 0, received = 0;
  const total = entries.reduce((n, [, r]) => n + (r.size ?? 0), 0);
  const t0 = Date.now();
  const tick = throttled(() => report && emit({ t: "progress", step: "assets", at: Date.now(), received, total: total || null, files: { done, total: entries.length, failed } }));
  if (report) emit({ t: "start", step: "assets", at: t0, total: total || null, files: { total: entries.length } });
  const problems: string[] = [];
  await Promise.all(entries.map(async ([p, ref]) => {
    let bytes = blobCache.get(ref.hash) ?? null;
    if (!bytes) {
      try { bytes = await readBytes(ref.url, (n) => { received += n; tick(); }); blobCache.set(ref.hash, bytes); }
      catch (e) { if (e instanceof FetchProblem && (e.status === 401 || e.status === 403)) { denied.add(p); post({ t: "auth", status: e.status }); } problems.push(`${p}: ${e instanceof FetchProblem ? e.message : reason(e)}`); wlog(`assets: ${p} unavailable (${problems[problems.length - 1]})`); }
    }
    if (bytes) done++; else failed++;
    tick();
    assets.set(p, { hash: ref.hash, bytes });
  }));
  // mapped after all downloads, in one call: never between the awaits above
  await wasm("map.assets", () => { for (const [p] of entries) { const a = assets.get(p)!; if (a.bytes) c.mapShadow(abs(p), a.bytes); else c.unmapShadow(abs(p)); } });
  tick.flush();
  if (report) emit({ t: "done", step: "assets", at: Date.now(), note: failed ? `${failed} missing from storage` : entries.length ? `${entries.length} files` : "none" });
}

async function warm(m: Extract<ToWorker, { t: "warm" }>) {
  wlog("warm: start");
  if (m.fontNote) fontNote = `using bundled fonts: ${m.fontNote}`;
  try { await Promise.all([compilerModule(), loadFonts(m.fonts)]); }
  catch (e) { wlog(`warm: ${reason(e)}`); }
}

let chain: Promise<void> = Promise.resolve();

async function compile(id: number, main: string) {
  const c = compiler;
  if (!c || !server) { post({ t: "crash", id, message: "The compiler is not ready." }); return; }
  const started = performance.now();
  emit({ t: "start", step: "compile", at: Date.now() }); // the first compile only: later starts are ignored once it is done
  const action = freshServer ? "reset" : "merge";
  try {
    const srv = server;
    const res = await wasm("compile", () => {
      if (freshServer) srv.reset();
      return c.compile({ mainFilePath: abs(main), incrementalServer: srv, diagnostics: "full", format: 0 as never });
    });
    if (!knownPaths.size) knownPaths = new Set([...text.keys(), ...assets.keys()]);
    const missing = new Set([...assets].filter(([p, a]) => !a.bytes && !denied.has(p)).map(([p]) => p));
    const diagnostics = explainFileErrors(((res.diagnostics ?? []) as unknown as RawDiagnostic[]).map(normalizeDiagnostic), { known: knownPaths, missing, sources: text });
    const data = res.result ?? null;
    if (data) freshServer = false;
    const ok = !!data && !diagnostics.some((d) => d.severity === "error");
    post({ t: "compiled", id, ok, data, action, diagnostics, ms: Math.round(performance.now() - started), missing: [...missing] }, data ? [data.buffer as ArrayBuffer] : []);
  } catch (e) {
    freshServer = true;
    crash(id, e);
  }
}

function crash(id: number | null, e: unknown) {
  post({ t: "crash", id, message: reason(e), fatal: !!poisoned, trace: poisoned ? trace.lines() : undefined });
}

/** Runs the geometry probe against the current sources: two queries, never touching the incremental preview state. */
async function probe(id: number, main: string) {
  const c = compiler;
  if (!c) { post({ t: "probe", id, pages: null, regions: null }); return; }
  let value: unknown = null;
  try {
    // (the driver's own `query` neither compiles first nor parses correctly in 0.7: drive the world directly)
    value = await wasm("probe", () => {
      c.mapShadow(PROBE_PATH, enc.encode(probeSource(main)));
      return c.runWithWorld({ mainFilePath: PROBE_PATH }, async (world) => { await world.compile(); return world.query({ selector: `<${PROBE_LABEL}>`, field: "value" }); });
    });
  } catch (e) {
    if (poisoned) { post({ t: "probe", id, pages: null, regions: null }); throw e; } // otherwise: the document does not compile right now
  }
  const pages = parseProbe(value), regions = parseRegions(value);
  post({ t: "probe", id, pages, regions });
}

const SNIPPET_PATH = "/__typst_collab_snippet__.typ";

/** Compiles a tiny standalone document (equation preview, symbol glyph) to vector; the incremental preview is untouched. */
async function snippet(id: number, source: string) {
  const c = compiler;
  if (!c) { post({ t: "snippet", id, data: null, error: "The compiler is not ready." }); return; }
  try {
    const res = await wasm("snippet", () => {
      c.mapShadow(SNIPPET_PATH, enc.encode(source));
      try { return c.compile({ mainFilePath: SNIPPET_PATH, diagnostics: "full", format: 0 as never }); }
      finally { c.unmapShadow(SNIPPET_PATH); }
    });
    const errors = ((res.diagnostics ?? []) as unknown as RawDiagnostic[]).map(normalizeDiagnostic).filter((d) => d.severity === "error");
    const data = res.result ?? null;
    post({ t: "snippet", id, data: errors.length ? null : data, error: errors[0]?.message ?? (data ? null : "No output") }, data && !errors.length ? [data.buffer as ArrayBuffer] : []);
  } catch (e) {
    post({ t: "snippet", id, data: null, error: reason(e) });
    if (poisoned) throw e;
  }
}

self.onmessage = (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  if (m.t === "module-pending") { expectModuleFromPage(); return; }
  if (m.t === "module") { expectModuleFromPage(); pageModule!.resolve(m.module); wlog("compiler: received from the page"); return; }
  if (m.t === "module-failed") { expectModuleFromPage(); pageModule!.reject(new Error("The compiler could not be downloaded (see the boot panel)")); return; }
  // Warm-ups run beside everything else: downloads overlap instead of queueing behind each other.
  if (m.t === "warm") { void warm(m); return; }
  // Serialise: a sync must finish before the compile that follows it starts.
  chain = chain.then(async () => {
    try {
      if (poisoned) throw new Error(poisoned); // a poisoned instance does nothing more: the engine replaces this worker
      if (m.t === "sync") await sync(m);
      else if (m.t === "probe") await probe(m.id, m.main);
      else if (m.t === "snippet") await snippet(m.id, m.source);
      else await compile(m.id, m.main);
    } catch (err) {
      crash(m.t === "sync" || (poisoned && m.t !== "compile") ? null : m.id, err);
    }
  });
};

// The compiler boots on the first sync (it needs the font set), so the engine can start talking right away.
post({ t: "ready" });
