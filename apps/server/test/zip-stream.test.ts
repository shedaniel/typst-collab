import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipSync, strToU8 } from "fflate";
import { getAssets } from "@typst-collab/shared";
import { memorySource, scanMultipart, sliceSource } from "../src/core/multipart";
import { spoolBody } from "../src/core/spool";
import { parseZip, planZip, readZipAssets } from "../src/core/zip";
import { makeCore, type TestCore } from "./helpers";

const cores: TestCore[] = [];
const dirs: string[] = [];
afterEach(() => { for (const c of cores.splice(0)) c.cleanup(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const scratch = () => { const d = mkdtempSync(join(tmpdir(), "zip-stream-")); dirs.push(d); return d; };
const randomBytes = (n: number) => { const b = new Uint8Array(n); for (let o = 0; o < n; o += 65536) crypto.getRandomValues(b.subarray(o, Math.min(n, o + 65536))); return b; };
const sha = (b: Uint8Array) => new Bun.CryptoHasher("sha256").update(b).digest("hex");
const toArrayBuffer = (b: Uint8Array) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

/** A project archive whose entries straddle the 4 MiB slices the inflater is fed in. */
function sample() {
  const big = randomBytes(9 * 1024 * 1024), zeros = new Uint8Array(10 * 1024 * 1024), small = randomBytes(1000);
  const zip = zipSync({
    "proj/main.typ": [strToU8("= hi\n"), { level: 6 }],
    "proj/sub/notes.txt": [strToU8("héllo wörld"), { level: 6 }],
    "proj/img/big.bin": [big, { level: 0 }],
    "proj/img/zeros.bin": [zeros, { level: 6 }],
    "proj/img/small.bin": [small, { level: 0 }],
    "proj/__MACOSX/junk.bin": [small, { level: 0 }],
    "proj/empty/": [new Uint8Array(0), { level: 0 }],
  });
  return { zip, big, zeros, small };
}

describe("two-pass ZIP import", () => {
  test("planZip + readZipAssets give exactly what parseZip gives, from memory and from a spooled file", async () => {
    const { zip, big, zeros, small } = sample();
    const whole = parseZip(zip);
    expect(Object.keys(whole.assets).sort()).toEqual(["img/big.bin", "img/small.bin", "img/zeros.bin"]);
    const spooled = await spoolBody(new Request("http://x/", { method: "POST", body: zip }), 64 * 1024 * 1024, () => new Error("too large"), scratch());
    try {
      for (const src of [zip, spooled]) {
        const plan = planZip(src);
        expect(plan.files).toEqual(whole.files);
        expect(plan.dirs).toEqual(whole.dirs);
        expect([plan.totalBytes, plan.fileCount, plan.skipped]).toEqual([whole.totalBytes, whole.fileCount, whole.skipped]);
        expect([...plan.assets.keys()].sort()).toEqual(Object.keys(whole.assets).sort());
        const got: Record<string, { bytes: Uint8Array; sha: string }> = {};
        await readZipAssets(src, plan, async (path, bytes, sha256) => { got[path] = { bytes: bytes.slice(), sha: sha256 }; });
        expect(Object.keys(got).sort()).toEqual(Object.keys(whole.assets).sort());
        for (const [path, want] of [["img/big.bin", big], ["img/zeros.bin", zeros], ["img/small.bin", small]] as const) {
          expect(Buffer.compare(got[path]!.bytes, want)).toBe(0);
          expect(got[path]!.sha).toBe(sha(want));
        }
      }
    } finally { spooled.remove(); }
  });

  test("the first pass keeps no asset data and enforces every limit; the second pass never needs to", () => {
    const { zip } = sample();
    const plan = planZip(zip);
    expect(plan.assets.size).toBe(3); // names only
    expect(() => planZip(zip, { maxTotalBytes: 5_000_000 })).toThrow(/too much data/);
    expect(() => planZip(zipSync({ a: [new Uint8Array(30_000_000), { level: 9 }] }))).toThrow(/decompression bomb/);
    expect(() => planZip(zip, { maxFiles: 2 })).toThrow(/too many files/);
    expect(() => planZip(strToU8("definitely not a zip file, but long enough to pass the size check"))).toThrow(/Not a valid ZIP/);
  });

  test("assets are handed over as they finish, with at most one slice of entries alive at a time", async () => {
    const { zip } = sample();
    const plan = planZip(zip);
    const order: string[] = [];
    let inflight = 0, peak = 0;
    await readZipAssets(zip, plan, async (path) => { inflight++; peak = Math.max(peak, inflight); order.push(path); await Bun.sleep(1); inflight--; });
    expect(order.sort()).toEqual(["img/big.bin", "img/small.bin", "img/zeros.bin"]);
    expect(peak).toBeLessThanOrEqual(4);
  });
});

describe("multipart scanning", () => {
  const form = (parts: [string, Uint8Array | string, string?][]) => {
    const f = new FormData();
    for (const [name, v, filename] of parts) f.append(name, typeof v === "string" ? v : new File([toArrayBuffer(v)], filename ?? "f.bin", { type: "application/zip" }));
    return f;
  };
  const encode = async (f: FormData) => { const r = new Request("http://x/", { method: "POST", body: f }); return { type: r.headers.get("content-type")!, body: new Uint8Array(await r.arrayBuffer()) }; };

  test("finds the same file part and fields as the runtime's parser, including bytes that look like boundaries", async () => {
    const tricky = new Uint8Array([...strToU8("\r\n--not-the-boundary\r\n\r\n"), ...randomBytes(300_000), ...strToU8("\r\n--")]);
    const { type, body } = await encode(form([["name", "My Project"], ["file", tricky, "weird \"name\".zip"], ["note", "later field"]]));
    const parts = scanMultipart(memorySource(body), type)!;
    expect(parts.map((p) => p.name)).toEqual(["name", "file", "note"]);
    const file = parts.find((p) => p.name === "file")!;
    expect(Buffer.compare(body.subarray(file.start, file.end), tricky)).toBe(0);
    const viaRuntime = (await new Response(body, { headers: { "content-type": type } }).formData()).get("file") as File;
    expect(file.filename).toBe('weird "name".zip'); // (the runtime's own parser cuts this at the inner quote)
    expect(viaRuntime.size).toBe(tricky.byteLength);
    expect(Buffer.compare(new Uint8Array(await viaRuntime.arrayBuffer()), body.subarray(file.start, file.end))).toBe(0);
  });

  test("works over a spooled file and a slice of it; returns null for things it does not understand", async () => {
    const payload = randomBytes(5 * 1024 * 1024);
    const { type, body } = await encode(form([["file", payload, "p.zip"]]));
    const spool = await spoolBody(new Request("http://x/", { method: "POST", body }), 64 * 1024 * 1024, () => new Error("too large"), scratch());
    try {
      const p = scanMultipart(spool, type)![0]!;
      const slice = sliceSource(spool, p.start, p.end);
      expect(slice.size).toBe(payload.byteLength);
      expect(Buffer.compare(Buffer.from(slice.read(1_000_000, 4096)), payload.subarray(1_000_000, 1_004_096))).toBe(0);
    } finally { spool.remove(); }
    expect(scanMultipart(memorySource(strToU8("no boundaries here")), "multipart/form-data")).toBeNull();
    expect(scanMultipart(memorySource(strToU8("--b\r\nContent-Disposition: form-data; name=\"x\"\r\n\r\nvalue")), "multipart/form-data; boundary=b")).toBeNull(); // unterminated
  });
});

describe("REST import", () => {
  async function setup(env: Record<string, string> = {}) {
    const core = await makeCore({ env });
    cores.push(core);
    return core;
  }
  const spoolLeftovers = (core: TestCore) => (existsSync(join(core.dir, "tmp")) ? readdirSync(join(core.dir, "tmp")) : []);

  test("multipart and raw imports store assets with the hash computed while streaming; the temp file is gone afterwards", async () => {
    const core = await setup();
    const { zip, big, small } = sample();
    const f = new FormData();
    f.append("file", new File([toArrayBuffer(zip)], "My Archive.zip", { type: "application/zip" }));
    const res = await core.app.request("/api/projects/import", { method: "POST", body: f });
    expect(res.status).toBe(201);
    const p = (await res.json()) as { id: string; name: string };
    expect(p.name).toBe("My Archive");
    const meta = await core.store.getAssetMeta(p.id, "img/big.bin");
    expect(meta!.hash).toBe(sha(big));
    expect((await core.store.getAssetMeta(p.id, "img/small.bin"))!.hash).toBe(sha(small));
    expect(Buffer.compare(Buffer.from((await core.store.getAssetBytes(p.id, "img/big.bin"))!), big)).toBe(0);
    const raw = await core.app.request("/api/projects/import?name=Raw", { method: "POST", headers: { "content-type": "application/zip" }, body: zip });
    expect(raw.status).toBe(201);
    expect(spoolLeftovers(core)).toEqual([]);
  }, 60_000);

  test("MAX_ZIP_MB caps the archive: 413 payload_too_large, nothing created, nothing left on disk", async () => {
    const core = await setup({ MAX_ZIP_MB: "1" });
    expect(core.config.runtime.maxZipMb).toBe(1);
    const zip = zipSync({ "a.bin": [randomBytes(3 * 1024 * 1024), { level: 0 }] });
    const before = (await core.store.listProjects()).length;
    for (const body of [zip, (() => { const f = new FormData(); f.append("file", new File([toArrayBuffer(zip)], "a.zip")); return f; })()]) {
      const res = await core.app.request("/api/projects/import?name=big", { method: "POST", headers: body instanceof FormData ? {} : { "content-type": "application/zip" }, body });
      expect(res.status).toBe(413);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("payload_too_large");
    }
    expect((await core.store.listProjects()).length).toBe(before);
    expect(spoolLeftovers(core)).toEqual([]);
  });

  test("a failed import (bomb) leaves no project and no temp file", async () => {
    const core = await setup();
    const bomb = zipSync({ "z.bin": [new Uint8Array(40_000_000), { level: 9 }] });
    const res = await core.app.request("/api/projects/import?name=bomb", { method: "POST", headers: { "content-type": "application/zip" }, body: bomb });
    expect(res.status).toBe(413);
    expect((await core.store.listProjects()).some((p) => p.name === "bomb")).toBe(false);
    expect(spoolLeftovers(core)).toEqual([]);
  });

  test("raw asset uploads: the hash computed while the body streams in equals the content hash; multipart uploads work in place", async () => {
    const core = await setup();
    const p = await core.store.createProject({ name: "assets" });
    const data = randomBytes(3_000_000);
    const put = await core.app.request(`/api/projects/${p.id}/assets/a.bin`, { method: "PUT", headers: { "content-type": "application/octet-stream" }, body: data });
    expect(put.status).toBe(200);
    expect(((await put.json()) as { hash: string }).hash).toBe(sha(data));
    const f = new FormData();
    f.append("file", new File([toArrayBuffer(data)], "b.bin", { type: "image/png" }));
    const mp = await core.app.request(`/api/projects/${p.id}/assets/b.bin`, { method: "PUT", body: f });
    expect(mp.status).toBe(200);
    expect(await mp.json()).toMatchObject({ hash: sha(data), mime: "image/png" });
    void getAssets;
  });
});
