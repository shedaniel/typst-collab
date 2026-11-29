import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { closeSync, mkdirSync, mkdtempSync, openSync, rmSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, brotliDecompressSync } from "node:zlib";
import { Hono } from "hono";
import { chunked, fileChunks } from "../src/core/send-file";
import { mountSpa } from "../src/core/static";

let dist: string;
let app: Hono;
const big = new Uint8Array(700_000);
for (let i = 0; i < big.length; i++) big[i] = (i * 2654435761) >>> 24; // pseudo-random: every byte offset is distinguishable
const bigBr = brotliCompressSync(big);
const bytes = async (res: Response) => new Uint8Array(await res.arrayBuffer());
const same = (a: Uint8Array, b: Uint8Array) => a.byteLength === b.byteLength && Buffer.compare(a, b) === 0;

beforeAll(() => {
  dist = mkdtempSync(join(tmpdir(), "typst-collab-stream-"));
  mkdirSync(join(dist, "assets"));
  writeFileSync(join(dist, "index.html"), "<!doctype html><title>x</title>");
  writeFileSync(join(dist, "assets", "engine-abc.wasm"), big);
  writeFileSync(join(dist, "assets", "engine-abc.wasm.br"), bigBr); // build-time sidecar (scripts/precompress-dist.ts)
  for (const f of ["huge-abc.wasm", "huge-abc.wasm.br"]) closeSync(openSync(join(dist, "assets", f), "w")), truncateSync(join(dist, "assets", f), 128 * 1024 * 1024); // sparse: no real memory/disk (the .br only needs its length)
  writeFileSync(join(dist, "assets", "stale-abc.wasm"), big);
  writeFileSync(join(dist, "assets", "stale-abc.wasm.br"), bigBr);
  const small = new TextEncoder().encode("export const x = 1;\n".repeat(300));
  writeFileSync(join(dist, "assets", "small-abc.js"), small);
  writeFileSync(join(dist, "assets", "small-abc.js.br"), brotliCompressSync(small)); // < 256 KiB: kept in memory at startup
  const old = new Date(Date.now() - 3_600_000); utimesSync(join(dist, "assets", "stale-abc.wasm.br"), old, old); // older than its source: must be ignored
  app = new Hono();
  mountSpa(app, dist, { precompress: false });
});
afterAll(() => rmSync(dist, { recursive: true, force: true }));
const get = (path: string, headers: Record<string, string> = {}) => app.request(path, { headers });

describe("bounded-memory bodies", () => {
  test("chunked() and fileChunks() reproduce every byte of a (sub)range", async () => {
    const read = async (s: ReadableStream<Uint8Array>) => new Uint8Array(await new Response(s).arrayBuffer());
    expect(same(await read(chunked(big)), big)).toBe(true);
    expect(same(await read(chunked(big, 1000, 300_001)), big.subarray(1000, 300_001))).toBe(true);
    const path = join(dist, "assets", "engine-abc.wasm");
    expect(same(await read(fileChunks(path, 0, big.length)), big)).toBe(true);
    expect(same(await read(fileChunks(path, 131_071, 262_145)), big.subarray(131_071, 262_145))).toBe(true);
    expect((await read(fileChunks(path, 5, 5))).byteLength).toBe(0);
  });

  test("a build-time .br sidecar is served as-is to brotli clients with an exact Content-Length", async () => {
    const res = await get("/assets/engine-abc.wasm", { "accept-encoding": "br, gzip" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-encoding")).toBe("br");
    expect(res.headers.get("content-length")).toBe(String(bigBr.byteLength));
    expect(res.headers.get("vary")).toContain("Accept-Encoding");
    const body = await bytes(res);
    expect(same(body, new Uint8Array(bigBr))).toBe(true);
    expect(same(new Uint8Array(brotliDecompressSync(body)), big)).toBe(true);
  });

  test("a small sidecar is served from memory (Content-Length exact, bytes exact)", async () => {
    const res = await get("/assets/small-abc.js", { "accept-encoding": "br" });
    expect(res.headers.get("content-encoding")).toBe("br");
    const body = await bytes(res);
    expect(res.headers.get("content-length")).toBe(String(body.byteLength));
    expect(new TextDecoder().decode(brotliDecompressSync(body))).toBe("export const x = 1;\n".repeat(300));
  });

  test("clients without brotli get gzip/identity of the original, never the sidecar", async () => {
    const id = await get("/assets/engine-abc.wasm", { "accept-encoding": "identity" });
    expect(id.headers.get("content-encoding")).toBeNull();
    expect(id.headers.get("content-length")).toBe(String(big.length));
    expect(same(await bytes(id), big)).toBe(true);
  });

  test("a sidecar older than its source file is ignored (stale build output)", async () => {
    const res = await get("/assets/stale-abc.wasm", { "accept-encoding": "br" });
    expect(res.headers.get("content-encoding")).toBe("gzip"); // on-demand path: > 256 KiB answers gzip first
  });

  test("Range responses stream the exact bytes from disk", async () => {
    for (const [header, a, b] of [["bytes=0-99", 0, 99], ["bytes=1000-500000", 1000, 500_000], ["bytes=699000-", 699_000, 699_999], ["bytes=-4096", 695_904, 699_999], ["bytes=0-", 0, 699_999]] as const) {
      const res = await get("/assets/engine-abc.wasm", { range: header });
      expect(res.status).toBe(206);
      expect(res.headers.get("content-range")).toBe(`bytes ${a}-${b}/${big.length}`);
      expect(same(await bytes(res), big.subarray(a, b + 1))).toBe(true);
    }
    expect((await get("/assets/engine-abc.wasm", { range: "bytes=9999999-" })).status).toBe(416);
  });

  test("HEAD and 304 carry no body", async () => {
    const first = await get("/assets/engine-abc.wasm", { "accept-encoding": "br" });
    const etag = first.headers.get("etag")!;
    const nm = await get("/assets/engine-abc.wasm", { "accept-encoding": "br", "if-none-match": etag });
    expect(nm.status).toBe(304);
    const head = await app.request("/assets/engine-abc.wasm", { method: "HEAD", headers: { "accept-encoding": "br" } });
    expect((await head.arrayBuffer()).byteLength).toBe(0);
  });

  test("Range, identity and big-sidecar bodies are streamed, not buffered (RSS stays flat for 40 un-read 128 MiB responses)", async () => {
    const gc = () => { Bun.gc(true); return process.memoryUsage().rss; };
    const before = gc();
    const open: Response[] = [];
    for (let i = 0; i < 40; i++) {
      const kind = i % 3;
      open.push(await get("/assets/huge-abc.wasm", kind === 0 ? { range: "bytes=0-" } : kind === 1 ? { "accept-encoding": "br" } : { "accept-encoding": "identity" }));
    }
    expect(open[0]!.status).toBe(206);
    expect(open[1]!.headers.get("content-encoding")).toBe("br");
    expect(open[2]!.headers.get("content-length")).toBe(String(128 * 1024 * 1024));
    // pull a little from each, as a slow socket would, without draining
    for (const r of open) { const rd = r.body!.getReader(); const { value } = await rd.read(); expect(value!.byteLength).toBeLessThanOrEqual(128 * 1024); rd.releaseLock(); }
    const grew = gc() - before;
    expect(grew).toBeLessThan(150 * 1024 * 1024); // buffering would be 40 x 128 MiB = 5 GiB
    for (const r of open) await r.body!.cancel();
  });
});
