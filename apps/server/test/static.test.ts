import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { Hono } from "hono";
import { Compressor, negotiate } from "../src/core/send-file";
import { mountSpa } from "../src/core/static";
import { until } from "./helpers";

let dist: string;
let app: Hono;
const wasm = new Uint8Array(600_000); // > 256 KiB: br is produced in the background, gzip serves meanwhile
const js = new TextEncoder().encode("export const hello = 'world';\n".repeat(400));
const dic = new TextEncoder().encode("3\nhello\nworld/S\nfoo\n".repeat(100));

beforeAll(() => {
  dist = mkdtempSync(join(tmpdir(), "typst-collab-dist-"));
  mkdirSync(join(dist, "assets"));
  mkdirSync(join(dist, "typst-fonts"));
  wasm.set([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);
  for (let i = 8; i < wasm.length; i++) wasm[i] = (i * 31) % 97 < 70 ? 0 : (i * 13) % 251;
  writeFileSync(join(dist, "index.html"), "<!doctype html><title>app</title>" + "<p>x</p>".repeat(100));
  writeFileSync(join(dist, "assets", "app-abc123.js"), js);
  writeFileSync(join(dist, "assets", "engine_bg-def456.wasm"), wasm);
  writeFileSync(join(dist, "assets", "index-xyz.dic"), dic);
  writeFileSync(join(dist, "assets", "photo.png"), new Uint8Array(2000));
  writeFileSync(join(dist, "typst-fonts", "Serif-Regular.otf"), wasm.slice(0, 5000));
  app = new Hono();
  mountSpa(app, dist, { precompress: false });
});
afterAll(() => rmSync(dist, { recursive: true, force: true }));

const get = (path: string, headers: Record<string, string> = {}, method = "GET") => app.request(path, { method, headers });

describe("negotiate", () => {
  test("prefers br over gzip and honours q=0 / wildcard", () => {
    expect(negotiate("gzip, deflate, br")).toBe("br");
    expect(negotiate("gzip")).toBe("gzip");
    expect(negotiate("gzip;q=1.0, br;q=0")).toBe("gzip");
    expect(negotiate("br;q=0, gzip;q=0")).toBeNull();
    expect(negotiate("*")).toBe("br");
    expect(negotiate("identity")).toBeNull();
    expect(negotiate("")).toBeNull();
    expect(negotiate(undefined)).toBeNull();
  });
});

describe("encoding of static files", () => {
  test("small text file: br, gzip and identity", async () => {
    const path = "/assets/app-abc123.js";
    const br = await get(path, { "accept-encoding": "gzip, br" });
    expect(br.headers.get("content-encoding")).toBe("br");
    expect(br.headers.get("vary")).toBe("Accept-Encoding");
    expect(br.headers.get("content-type")).toContain("text/javascript");
    const brBytes = new Uint8Array(await br.arrayBuffer());
    expect(Number(br.headers.get("content-length"))).toBe(brBytes.length);
    expect(brBytes.length).toBeLessThan(js.length / 10);
    expect(new Uint8Array(brotliDecompressSync(brBytes))).toEqual(js);

    const gz = await get(path, { "accept-encoding": "gzip" });
    expect(gz.headers.get("content-encoding")).toBe("gzip");
    expect(new Uint8Array(gunzipSync(new Uint8Array(await gz.arrayBuffer())))).toEqual(js);

    const id = await get(path, { "accept-encoding": "identity" });
    expect(id.headers.get("content-encoding")).toBeNull();
    expect(id.headers.get("vary")).toBe("Accept-Encoding");
    expect(Number(id.headers.get("content-length"))).toBe(js.length);
    expect(new Uint8Array(await id.arrayBuffer())).toEqual(js);
  });

  test("wasm: application/wasm, immutable, big file falls back to gzip until brotli is ready", async () => {
    const path = "/assets/engine_bg-def456.wasm";
    const first = await get(path, { "accept-encoding": "br, gzip" });
    expect(first.headers.get("content-type")).toBe("application/wasm");
    expect(first.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(["br", "gzip"]).toContain(first.headers.get("content-encoding")!);
    const firstBytes = new Uint8Array(await first.arrayBuffer());
    expect(Number(first.headers.get("content-length"))).toBe(firstBytes.length);
    expect(new Uint8Array(first.headers.get("content-encoding") === "br" ? brotliDecompressSync(firstBytes) : gunzipSync(firstBytes))).toEqual(wasm);

    await until(async () => (await get(path, { "accept-encoding": "br" })).headers.get("content-encoding") === "br");
    const br = await get(path, { "accept-encoding": "br" });
    const bytes = new Uint8Array(await br.arrayBuffer());
    expect(bytes.length).toBeLessThan(wasm.length / 3);
    expect(Number(br.headers.get("content-length"))).toBe(bytes.length);
    expect(new Uint8Array(brotliDecompressSync(bytes))).toEqual(wasm);
    // the response for a client without Accept-Encoding is the original bytes
    expect(new Uint8Array(await (await get(path)).arrayBuffer())).toEqual(wasm);
  });

  test("already-compressed types are never re-encoded", async () => {
    const r = await get("/assets/photo.png", { "accept-encoding": "br, gzip" });
    expect(r.headers.get("content-encoding")).toBeNull();
    expect(r.headers.get("content-type")).toBe("image/png");
    expect(Number(r.headers.get("content-length"))).toBe(2000);
  });

  test("HEAD reports the encoded length without a body", async () => {
    const r = await get("/assets/app-abc123.js", { "accept-encoding": "br" }, "HEAD");
    expect(r.status).toBe(200);
    expect(r.headers.get("content-encoding")).toBe("br");
    expect(Number(r.headers.get("content-length"))).toBeGreaterThan(0);
    expect((await r.arrayBuffer()).byteLength).toBe(0);
  });
});

describe("caching headers and conditional requests", () => {
  test("hashed assets immutable; fonts a week; index revalidated; dictionaries typed + cacheable", async () => {
    expect((await get("/assets/app-abc123.js")).headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    const font = await get("/typst-fonts/Serif-Regular.otf", { "accept-encoding": "br" });
    expect(font.headers.get("cache-control")).toBe("public, max-age=604800");
    expect(font.headers.get("content-type")).toBe("font/otf");
    expect(font.headers.get("content-encoding")).toBe("br");
    expect(font.headers.get("etag")).toBeTruthy();
    const dicRes = await get("/assets/index-xyz.dic", { "accept-encoding": "gzip" });
    expect(dicRes.headers.get("cache-control")).toContain("immutable");
    expect(dicRes.headers.get("content-type")).toBe("application/octet-stream");
    expect(dicRes.headers.get("content-encoding")).toBe("gzip");
    for (const p of ["/", "/p/abc123", "/index.html"]) {
      const r = await get(p);
      expect(r.status).toBe(200);
      expect(r.headers.get("cache-control")).toBe("no-cache");
      expect(r.headers.get("content-type")).toContain("text/html");
    }
  });

  test("304 for matching ETag regardless of encoding, weak validators and lists; changed ETag gets a body", async () => {
    const path = "/assets/engine_bg-def456.wasm";
    const etag = (await get(path)).headers.get("etag")!;
    expect(etag).toMatch(/^W\//);
    for (const inm of [etag, `"nope", ${etag}`, "*", etag.slice(2)]) {
      for (const ae of ["br", "gzip", "identity"]) {
        const r = await get(path, { "if-none-match": inm, "accept-encoding": ae });
        expect(r.status).toBe(304);
        expect(r.headers.get("etag")).toBe(etag);
        expect(r.headers.get("vary")).toBe("Accept-Encoding");
        expect(r.headers.get("cache-control")).toContain("immutable");
        expect((await r.arrayBuffer()).byteLength).toBe(0);
      }
    }
    expect((await get(path, { "if-none-match": 'W/"stale"' })).status).toBe(200);
  });

  test("API-looking and missing paths keep their JSON 404s", async () => {
    expect((await get("/api/nothing")).status).toBe(404);
    expect((await get("/assets/missing-1.js")).status).toBe(404);
  });
});

describe("Range", () => {
  test("is served as identity even when br/gzip is accepted, with exact bytes", async () => {
    const path = "/assets/engine_bg-def456.wasm";
    const r = await get(path, { range: "bytes=8-107", "accept-encoding": "br, gzip" });
    expect(r.status).toBe(206);
    expect(r.headers.get("content-encoding")).toBeNull();
    expect(r.headers.get("content-range")).toBe(`bytes 8-107/${wasm.length}`);
    expect(r.headers.get("content-length")).toBe("100");
    expect(r.headers.get("content-type")).toBe("application/wasm");
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(wasm.slice(8, 108));

    const suffix = await get(path, { range: "bytes=-16" });
    expect(new Uint8Array(await suffix.arrayBuffer())).toEqual(wasm.slice(-16));
    const unsat = await get(path, { range: `bytes=${wasm.length}-`, "accept-encoding": "br" });
    expect(unsat.status).toBe(416);
    expect(unsat.headers.get("content-range")).toBe(`bytes */${wasm.length}`);
  });
});

describe("precompression", () => {
  test("warm() fills the brotli cache (fast pass, then best quality)", async () => {
    const c = new Compressor();
    const path = join(dist, "assets", "engine_bg-def456.wasm");
    const etag = 'W/"x"';
    expect(c.peek("br", path, etag)).toBeNull();
    await c.warm([{ path, etag, size: wasm.length }], async () => wasm);
    const hit = c.peek("br", path, etag)!;
    expect(new Uint8Array(brotliDecompressSync(hit))).toEqual(wasm);
    expect(c.peek("br", path, 'W/"other"')).toBeNull(); // keyed by ETag: a changed file is never served stale
  }, 30_000);
});
