/// <reference lib="webworker" />
import { createTypstCompiler, FetchPackageRegistry, MemoryAccessModel, initOptions, type TypstCompiler } from "@myriaddreamin/typst.ts";
import type { IncrementalServer } from "@myriaddreamin/typst.ts/compiler";
import compilerWasm from "@myriaddreamin/typst-ts-web-compiler/wasm?url";
import type { AssetRef, FromWorker, ToWorker } from "./protocol";
import { normalizeDiagnostic, type RawDiagnostic } from "./diagnostics";

declare const self: DedicatedWorkerGlobalScope;
const post = (m: FromWorker, transfer: Transferable[] = []) => self.postMessage(m, transfer);

/** `@preview` packages come through the server's caching proxy, never packages.typst.org directly. */
class ServerPackageRegistry extends FetchPackageRegistry {
  override resolvePath(spec: { name: string; version: string }) {
    return `${self.location.origin}/api/packages/preview/${spec.name}-${spec.version}.tar.gz`;
  }
}

const enc = new TextEncoder();
const text = new Map<string, string>();
const assets = new Map<string, { hash: string; bytes: Uint8Array | null }>();
const blobCache = new Map<string, Uint8Array>(); // by content hash
let fontRefs: AssetRef[] = [];
let compiler: TypstCompiler | null = null;
let server: IncrementalServer | null = null;
let releaseServer: (() => void) | null = null;
let freshServer = true;
let bootToken = 0;
let fontKey = "";

const abs = (p: string) => "/" + p;

const FONT_CACHE = "typst-collab-fonts-v1";

/** Font bytes come from Cache Storage when we have fetched them before (keyed by file + size or content hash). */
async function fontBytes(ref: AssetRef): Promise<Uint8Array | null> {
  const key = new Request(`${self.location.origin}/__font-cache/${encodeURIComponent(ref.hash)}`);
  try {
    const cache = await caches.open(FONT_CACHE);
    const hit = await cache.match(key);
    if (hit) return new Uint8Array(await hit.arrayBuffer());
    const bytes = await fetchBytes(ref.url);
    if (bytes) await cache.put(key, new Response(bytes as BufferSource));
    return bytes;
  } catch {
    return fetchBytes(ref.url);
  }
}

async function fetchBytes(url: string): Promise<Uint8Array | null> {
  try {
    const res = await fetch(url);
    return res.ok ? new Uint8Array(await res.arrayBuffer()) : null;
  } catch { return null; }
}

async function boot(reason: "start" | "fonts") {
  const token = ++bootToken;
  post({ t: "booting", reason });
  releaseServer?.();
  server = null;
  const c = createTypstCompiler();
  const am = new MemoryAccessModel();
  const loaded = await Promise.all(fontRefs.map(fontBytes));
  const fontData = loaded.filter((b): b is Uint8Array => !!b);
  await c.init({
    getModule: () => compilerWasm,
    beforeBuild: [
      initOptions.loadFonts(fontData, { assets: false }),
      initOptions.withAccessModel(am),
      initOptions.withPackageRegistry(new ServerPackageRegistry(am)),
    ],
  });
  if (token !== bootToken) return;
  compiler = c;
  freshServer = true;
  await new Promise<void>((ready) => {
    void c.withIncrementalServer((s) => new Promise<void>((release) => { server = s; releaseServer = release; ready(); }));
  });
  for (const [p, t] of text) c.mapShadow(abs(p), enc.encode(t));
  for (const [p, a] of assets) if (a.bytes) c.mapShadow(abs(p), a.bytes);
}

async function sync(m: Extract<ToWorker, { t: "sync" }>) {
  const nextFontKey = m.fonts.map((f) => f.hash).sort().join(",");
  if (nextFontKey !== fontKey || !compiler) { const reason = compiler ? "fonts" : "start"; fontKey = nextFontKey; fontRefs = m.fonts; await boot(reason); }
  const c = compiler!;
  for (const p of m.removeText) { text.delete(p); c.unmapShadow(abs(p)); }
  for (const [p, t] of Object.entries(m.text)) { text.set(p, t); c.mapShadow(abs(p), enc.encode(t)); }
  for (const p of m.removeAssets) { assets.delete(p); c.unmapShadow(abs(p)); }
  await Promise.all(Object.entries(m.assets).map(async ([p, ref]) => {
    let bytes = blobCache.get(ref.hash) ?? null;
    if (!bytes) { bytes = await fetchBytes(ref.url); if (bytes) blobCache.set(ref.hash, bytes); }
    assets.set(p, { hash: ref.hash, bytes });
    if (bytes) c.mapShadow(abs(p), bytes); else c.unmapShadow(abs(p));
  }));
}

let chain: Promise<void> = Promise.resolve();

async function compile(id: number, main: string) {
  const c = compiler;
  if (!c || !server) { post({ t: "crash", id, message: "The compiler is not ready." }); return; }
  const started = performance.now();
  const action = freshServer ? "reset" : "merge";
  try {
    if (freshServer) server.reset();
    const res = await c.compile({ mainFilePath: abs(main), incrementalServer: server, diagnostics: "full", format: 0 as never });
    const diagnostics = ((res.diagnostics ?? []) as unknown as RawDiagnostic[]).map(normalizeDiagnostic);
    const data = res.result ?? null;
    if (data) freshServer = false;
    const ok = !!data && !diagnostics.some((d) => d.severity === "error");
    post({ t: "compiled", id, ok, data, action, diagnostics, ms: Math.round(performance.now() - started) }, data ? [data.buffer as ArrayBuffer] : []);
  } catch (e) {
    freshServer = true;
    post({ t: "crash", id, message: e instanceof Error ? e.message : String(e) });
  }
}

self.onmessage = (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  // Serialise: a sync must finish before the compile that follows it starts.
  chain = chain.then(async () => {
    try {
      if (m.t === "sync") await sync(m);
      else await compile(m.id, m.main);
    } catch (err) {
      post({ t: "crash", id: m.t === "compile" ? m.id : null, message: err instanceof Error ? err.message : String(err) });
    }
  });
};

// The compiler boots on the first sync (it needs the font set), so the engine can start talking right away.
post({ t: "ready" });
