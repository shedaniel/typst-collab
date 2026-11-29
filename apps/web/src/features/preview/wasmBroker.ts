import compilerWasm from "@myriaddreamin/typst-ts-web-compiler/wasm?url";
import { bootDispatch, bootLog } from "./bootStore";
import type { StepError } from "./bootProgress";

/**
 * The Typst compiler (a 28 MB wasm) is downloaded ONCE per page, here, and the compiled `WebAssembly.Module` is handed to every worker
 * that needs it (`postMessage` can transfer a module). Before, each worker (the warm-up one, the preview's, the page-diff and snippet
 * workers) downloaded it itself: on a cold HTTP cache two simultaneous requests for the same URL can make the second fail (Chromium's
 * `net::ERR_CACHE_WRITE_FAILURE`) and the preview stayed stuck. One in-flight promise, one retry after a failed download.
 */
let inflight: Promise<WebAssembly.Module> | null = null;
let ready: WebAssembly.Module | null = null;

class Problem extends Error { constructor(message: string, readonly status?: number, readonly received = 0, readonly retryable = true) { super(message); } }

const url = () => new URL(compilerWasm, location.origin).href;
const shown = () => { const u = new URL(url()); return u.pathname + u.search; };
const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function attempt(first: boolean): Promise<WebAssembly.Module> {
  const t0 = Date.now();
  bootDispatch({ t: "start", step: "compiler", at: t0, total: __COMPILER_WASM_BYTES__ || null, note: first ? null : "second try" });
  bootLog.page(`compiler: GET ${shown()}${first ? "" : " (retry)"}`);
  let res: Response;
  try { res = await fetch(url(), first ? undefined : { cache: "reload" }); } catch (e) { throw new Problem(`Network error: ${reason(e)}`); }
  const type = res.headers.get("content-type") ?? "";
  if (!res.ok) throw new Problem(`HTTP ${res.status} ${res.statusText}`.trim(), res.status, 0, res.status >= 500 || res.status === 429);
  if (/text\/html/i.test(type)) throw new Problem("Got an HTML page instead of the compiler (a proxy error page, or the app's fallback route)", res.status, 0, false);
  if (!res.body) throw new Problem("The response has no body", res.status);
  const len = Number(res.headers.get("content-length")) || 0;
  // a compressed response reports its compressed length while the stream is decoded: trust the known size instead
  const total = res.headers.get("content-encoding") ? __COMPILER_WASM_BYTES__ || null : len || __COMPILER_WASM_BYTES__ || null;
  let received = 0, firstChunk = true, notWasm: string | null = null, last = 0;
  const counted = res.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, ctl) {
      if (firstChunk) {
        firstChunk = false;
        const magic = chunk[0] === 0 && chunk[1] === 0x61 && chunk[2] === 0x73 && chunk[3] === 0x6d;
        if (!magic) { notWasm = chunk[0] === 0x3c ? "Got an HTML page instead of the compiler (a proxy error page, or the app's fallback route)" : "The file is not WebAssembly (bad magic number)"; ctl.error(new Error(notWasm)); return; }
      }
      received += chunk.length;
      const now = Date.now();
      if (now - last > 120) { last = now; bootDispatch({ t: "progress", step: "compiler", at: now, received, total }); }
      ctl.enqueue(chunk);
    },
  }));
  let module: WebAssembly.Module;
  try { module = await WebAssembly.compileStreaming(new Response(counted, { headers: { "content-type": "application/wasm" } })); }
  catch (e) { throw new Problem(notWasm ?? (received < (total ?? 1) * 0.99 && received > 0 ? `Download interrupted: ${reason(e)}` : `WebAssembly could not be compiled: ${reason(e)}`), res.status, received, !notWasm); }
  bootDispatch({ t: "progress", step: "compiler", at: Date.now(), received, total });
  bootDispatch({ t: "done", step: "compiler", at: Date.now(), note: `${(received / 1048576).toFixed(1)} MB in ${((Date.now() - t0) / 1000).toFixed(1)} s` });
  bootLog.page(`compiler: ready, ${received} bytes in ${Date.now() - t0} ms`);
  return module;
}

async function download(): Promise<WebAssembly.Module> {
  try { return await attempt(true); }
  catch (e) {
    if (e instanceof Problem && !e.retryable) return fail(e);
    bootLog.page(`compiler: first download failed (${reason(e)}); trying once more`);
    await new Promise((r) => setTimeout(r, 400));
    try { return await attempt(false); } catch (e2) { return fail(e2); }
  }
}

function fail(e: unknown): never {
  const p = e instanceof Problem ? e : new Problem(reason(e));
  const error: StepError = { reason: p.message, url: shown(), status: p.status, received: p.received };
  bootDispatch({ t: "fail", step: "compiler", at: Date.now(), error });
  bootLog.page(`compiler: FAILED ${p.message}`);
  throw p;
}

/** The compiler module: one download per page for everybody, a second try after a failure, then the failure is reported once. */
export function getCompilerModule(): Promise<WebAssembly.Module> {
  if (ready) return Promise.resolve(ready);
  return (inflight ??= download().then((m) => { ready = m; return m; }).catch((e) => { inflight = null; throw e; }));
}

/** Test helper. */
export function resetCompilerModuleForTests() { inflight = null; ready = null; }
