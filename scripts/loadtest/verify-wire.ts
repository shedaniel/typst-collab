/**
 * Byte-exact wire check against a REAL server (not app.request): sidecar br, gzip/br fallbacks, identity, Range variants, font API, HEAD, 304,
 * Content-Length presence. `bun verify-wire.ts` (needs WEB_DIST_DIR and FONT_DIR; set LT_DOCKER=1 to verify the Linux/sendfile path).
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { BASE, fontFiles, log, save, sleep, startServer } from "./lib";
const sha = (b: Uint8Array | Buffer) => createHash("sha256").update(b).digest("hex");
const dist = process.env.WEB_DIST_DIR!;
const wasmName = readdirSync(join(dist, "assets")).find((f) => /typst_ts_web_compiler_bg.*\.wasm$/.test(f))!;
const wasm = readFileSync(join(dist, "assets", wasmName));
const jsName = readdirSync(join(dist, "assets")).find((f) => /^WorkspacePage-.*\.js$/.test(f))!;
const js = readFileSync(join(dist, "assets", jsName));
const font = fontFiles(1)[0]!; const fontBytes = readFileSync(join(process.env.FONT_DIR!, font.file));
const s = await startServer("wire");
await sleep(1500);
const checks: { name: string; ok: boolean; detail?: string }[] = [];
const get = async (path: string, headers: Record<string, string> = {}, method = "GET") => { const r = await fetch(BASE + path, { method, headers, decompress: false } as RequestInit); const b = new Uint8Array(await r.arrayBuffer()); return { r, b }; };
const check = (name: string, ok: boolean, detail = "") => { checks.push({ name, ok, detail }); log(`${ok ? "PASS" : "FAIL"} ${name} ${detail}`); };
const wasmUrl = `/assets/${wasmName}`;

{ const { r, b } = await get(wasmUrl, { "accept-encoding": "br" }); const cl = r.headers.get("content-length");
  const sidecar = existsSync(join(dist, "assets", wasmName + ".br"));
  const ce = r.headers.get("content-encoding"); check("wasm br request: decodes to the original (br sidecar/cache, or gzip while brotli is still being produced)", sha(ce === "br" ? brotliDecompressSync(b) : ce === "gzip" ? gunzipSync(b) : b) === sha(wasm), `encoding=${ce} sidecarOnDisk=${sidecar}`);
  check("wasm br: Content-Length, if present, is exact (chunked is accepted: Bun/Hono drop it for file bodies)", cl === null || Number(cl) === b.byteLength, `content-length=${cl} transfer-encoding=${r.headers.get("transfer-encoding")} body=${b.byteLength}`);
  if (sidecar) check("wasm br: bytes equal the .br file", sha(b) === sha(readFileSync(join(dist, "assets", wasmName + ".br")))); }
{ const { r, b } = await get(wasmUrl, { "accept-encoding": "gzip" }); check("wasm gzip: decodes to the original", sha(r.headers.get("content-encoding") === "gzip" ? gunzipSync(b) : b) === sha(wasm), `encoding=${r.headers.get("content-encoding")}`); }
{ const { r, b } = await get(wasmUrl, { "accept-encoding": "identity" }); check("wasm identity: exact bytes (Content-Length, if present, exact)", sha(b) === sha(wasm) && (r.headers.get("content-length") === null || Number(r.headers.get("content-length")) === wasm.byteLength), `content-length=${r.headers.get("content-length")}`); }
for (const [h, a, e] of [["bytes=0-", 0, wasm.length], ["bytes=1000-5000", 1000, 5001], ["bytes=-65536", wasm.length - 65536, wasm.length], ["bytes=27000000-", 27000000, wasm.length], ["bytes=0-0", 0, 1]] as const) {
  const { r, b } = await get(wasmUrl, { range: h, "accept-encoding": "br" });
  check(`wasm Range ${h}`, r.status === 206 && sha(b) === sha(wasm.subarray(a, e)) && r.headers.get("content-range") === `bytes ${a}-${e - 1}/${wasm.length}`, `status=${r.status} len=${b.byteLength} content-length=${r.headers.get("content-length")}`);
}
{ const { r, b } = await get(`/assets/${jsName}`, { "accept-encoding": "br" }); check("js br: decodes to the original", sha(r.headers.get("content-encoding") === "br" ? brotliDecompressSync(b) : b) === sha(js), `encoding=${r.headers.get("content-encoding")}`); }
// font API: no sidecar, on-demand compression (gzip first for big files, br after the background job)
const fpath = `/api/fonts/files/${font.file}`;
for (const enc of ["br", "br", "gzip", "identity"]) {
  if (enc === "br" && checks.some((c) => c.name.startsWith("font br #2"))) {}
  const { r, b } = await get(fpath, { "accept-encoding": enc }); const ce = r.headers.get("content-encoding");
  const dec = ce === "br" ? brotliDecompressSync(b) : ce === "gzip" ? gunzipSync(b) : b;
  check(`font ${enc} (served ${ce ?? "identity"}): decodes to the original`, sha(dec) === sha(fontBytes), `${(b.byteLength / 1048576).toFixed(1)} MB content-length=${r.headers.get("content-length")}`);
  if (enc === "br") await sleep(8000); // let the background brotli finish
}
for (const [h, a, e] of [["bytes=0-65535", 0, 65536], ["bytes=-1000", fontBytes.length - 1000, fontBytes.length], ["bytes=100-", 100, fontBytes.length]] as const) {
  const { r, b } = await get(fpath, { range: h }); check(`font Range ${h}`, r.status === 206 && sha(b) === sha(fontBytes.subarray(a, e)), `status=${r.status}`);
}
{ const first = await get(fpath, { "accept-encoding": "identity" }); const etag = first.r.headers.get("etag")!;
  const nm = await get(fpath, { "if-none-match": etag }); check("font If-None-Match -> 304 without body", nm.r.status === 304 && nm.b.byteLength === 0);
  const head = await get(fpath, { "accept-encoding": "br" }, "HEAD"); check("font HEAD has no body", head.b.byteLength === 0 && head.r.status === 200); }
// 20 concurrent mixed requests: every body must still be exact
{ const res = await Promise.all(Array.from({ length: 40 }, (_, i) => get(i % 2 ? wasmUrl : fpath, { "accept-encoding": "br" }))); check("40 concurrent br downloads all exact", res.every(({ r, b }, i) => { const ce = r.headers.get("content-encoding"); const dec = ce === "br" ? brotliDecompressSync(b) : ce === "gzip" ? gunzipSync(b) : b; return sha(dec) === sha(i % 2 ? wasm : fontBytes); })); }
save("wire-" + (process.env.LT_DOCKER ? "linux" : "macos") + "-" + (existsSync(join(dist, "assets", wasmName + ".br")) ? "sidecar" : "nosidecar"), checks);
log(`${checks.filter((c) => c.ok).length}/${checks.length} passed`);
await s.stop();
process.exit(checks.every((c) => c.ok) ? 0 : 1);
