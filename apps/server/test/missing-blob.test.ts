import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { withMissingAssetHints } from "../src/compile/service";
import { makeCore, type TestCore } from "./helpers";

// A real 1x1 PNG so Typst can decode it once the blob is restored.
const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABAQMAAAAl21bKAAAAIGNIUk0AAHomAACAhAAA+gAAAIDoAAB1MAAA6mAAADqYAAAXcJy6UTwAAAADUExURf8AABniCTcAAAAHdElNRQfqCx0LIg7i96jRAAAAJXRFWHRkYXRlOmNyZWF0ZQAyMDI2LTExLTI5VDExOjM0OjE0KzAwOjAwLdrDcAAAACV0RVh0ZGF0ZTptb2RpZnkAMjAyNi0xMS0yOVQxMTozNDoxNCswMDowMFyHe8wAAAAodEVYdGRhdGU6dGltZXN0YW1wADIwMjYtMTEtMjlUMTE6MzQ6MTQrMDA6MDALkloTAAAACklEQVQI12NgAAAAAgAB4iG8MwAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
const hasTypst = Bun.which(process.env.TYPST_BIN || "typst") !== null;

let core: TestCore;
let id: string;
let lostHash: string;
const lostKey = () => `projects/${id}/blobs/${lostHash}`;

beforeEach(async () => {
  core = await makeCore({ modules: true });
  id = (await core.store.createProject({ name: "missing" })).id;
  await core.store.writeText(id, "main.typ", '#image("images/logo.png", width: 1cm)\n');
  lostHash = (await core.store.putAsset(id, "images/logo.png", PNG)).hash;
  await core.store.putAsset(id, "images/ok.png", new Uint8Array([1, 2, 3]));
  core.blobs.objects.delete(lostKey()); // the bucket got wiped; metadata still references the blob
});
afterEach(() => core.cleanup());

const call = (path: string, init?: RequestInit) => core.app.request(path, init);

describe("workspace materialization", () => {
  test("skips the missing blob, keeps going, flush does not throw", async () => {
    const lease = await core.store.acquireWorkspace(id);
    await lease.flush();
    expect(existsSync(join(lease.dir, "main.typ"))).toBe(true);
    expect(existsSync(join(lease.dir, "images/ok.png"))).toBe(true);
    expect(existsSync(join(lease.dir, "images/logo.png"))).toBe(false);
    lease.release();
  });

  test("warns once per blob per minute and does not hammer storage", async () => {
    const warns: string[] = [];
    const saved = process.env.LOG_SILENT, orig = console.error;
    delete process.env.LOG_SILENT;
    console.error = (line: string) => { if (String(line).includes("asset blob missing")) warns.push(line); };
    let gets = 0;
    const get = core.blobs.get.bind(core.blobs);
    core.blobs.get = async (k, r) => { if (k === lostKey()) gets++; return get(k, r); };
    try {
      const lease = await core.store.acquireWorkspace(id);
      for (let i = 0; i < 5; i++) { await core.store.writeText(id, "main.typ", `#image("images/logo.png") ${i}`); await lease.flush(); }
      lease.release();
    } finally {
      console.error = orig;
      if (saved !== undefined) process.env.LOG_SILENT = saved;
    }
    expect(warns).toHaveLength(1);
    expect(gets).toBe(1);
  });

  test("re-uploading the asset repairs the workspace right away", async () => {
    const lease = await core.store.acquireWorkspace(id);
    await lease.flush();
    expect(existsSync(join(lease.dir, "images/logo.png"))).toBe(false);
    await core.store.putAsset(id, "images/logo.png", PNG);
    await lease.flush();
    expect(new Uint8Array(readFileSync(join(lease.dir, "images/logo.png")))).toEqual(PNG);
    lease.release();
  });
});

describe("tree and asset endpoint", () => {
  test("tree flags only the missing asset; flag clears after re-upload", async () => {
    const tree = (await (await call(`/api/projects/${id}/tree`)).json()) as { path: string; missing?: boolean }[];
    expect(tree.find((e) => e.path === "images/logo.png")?.missing).toBe(true);
    expect(tree.find((e) => e.path === "images/ok.png")).not.toHaveProperty("missing");
    expect(tree.find((e) => e.path === "main.typ")).not.toHaveProperty("missing");
    await call(`/api/projects/${id}/assets/images/logo.png`, { method: "PUT", headers: { "content-type": "image/png" }, body: PNG });
    const after = (await (await call(`/api/projects/${id}/tree`)).json()) as { path: string; missing?: boolean }[];
    expect(after.find((e) => e.path === "images/logo.png")).not.toHaveProperty("missing");
  });

  test("tree still works when storage cannot be listed", async () => {
    core.blobs.list = async () => { throw new Error("s3 down"); };
    const r = await call(`/api/projects/${id}/tree`);
    expect(r.status).toBe(200);
    expect(((await r.json()) as { missing?: boolean }[]).some((e) => e.missing)).toBe(false);
  });

  test("GET asset answers 404 asset_blob_missing", async () => {
    for (const init of [undefined, { headers: { range: "bytes=0-3" } }]) {
      const r = await call(`/api/projects/${id}/assets/images/logo.png`, init);
      expect(r.status).toBe(404);
      expect(await r.json()).toEqual({ error: { code: "asset_blob_missing", message: "Asset content is missing from storage; re-upload it." } });
    }
    expect((await call(`/api/projects/${id}/assets/images/ok.png`)).status).toBe(200);
    expect((await call(`/api/projects/${id}/assets/nope.png`)).status).toBe(404); // unknown asset keeps the plain not_found
  });

  test("zip export skips the missing blob instead of failing", async () => {
    const r = await call(`/api/projects/${id}/export.zip`);
    expect(r.status).toBe(200);
    const names = Object.keys(unzipSync(new Uint8Array(await r.arrayBuffer())));
    expect(names).toContain("images/ok.png");
    expect(names).not.toContain("images/logo.png");
  });
});

describe("compile diagnostics", () => {
  (hasTypst ? test : test.skip)("check reports Typst's error plus a re-upload hint; ok again after re-upload", async () => {
    const r = await call(`/api/projects/${id}/check`);
    expect(r.status).toBe(200);
    const res = (await r.json()) as { ok: boolean; diagnostics: { file: string | null; line: number; severity: string; message: string }[] };
    expect(res.ok).toBe(false);
    const msgs = res.diagnostics.map((d) => d.message);
    expect(msgs.some((m) => /not found/i.test(m) && m.includes("images/logo.png"))).toBe(true);
    const hint = res.diagnostics.find((d) => d.message === 'Asset "images/logo.png" is missing from storage — re-upload it')!;
    expect(hint).toMatchObject({ severity: "error", file: "main.typ" });

    await core.store.putAsset(id, "images/logo.png", PNG);
    const fixed = (await (await call(`/api/projects/${id}/check`)).json()) as { ok: boolean };
    expect(fixed.ok).toBe(true);
  });

  test("hint is only added when an error mentions the missing path", () => {
    const d = (message: string, severity: "error" | "warning" = "error") => ({ file: "main.typ", line: 3, column: 2, severity, message });
    expect(withMissingAssetHints([d("something else")], ["a.png"])).toHaveLength(1);
    expect(withMissingAssetHints([d("file not found (searched at /tmp/x/a.png)", "warning")], ["a.png"])).toHaveLength(1);
    const out = withMissingAssetHints([d("file not found (searched at /tmp/x/a.png)"), d("file not found (searched at /tmp/x/a.png)")], ["a.png"]);
    expect(out.map((x) => x.message)).toEqual(["file not found (searched at /tmp/x/a.png)", 'Asset "a.png" is missing from storage — re-upload it', "file not found (searched at /tmp/x/a.png)"]);
    expect(withMissingAssetHints([d("x")], [])).toHaveLength(1);
  });
});

describe("GC and restore", () => {
  test("gc survives failing deletes and missing blobs", async () => {
    core.blobs.objects.set(`projects/${id}/blobs/junk1`, { data: new Uint8Array([1]), at: 0 });
    for (let i = 0; i < 150; i++) core.blobs.objects.set(`projects/${id}/blobs/j${i}`, { data: new Uint8Array([1]), at: 0 });
    const del = core.blobs.delete.bind(core.blobs);
    let calls = 0;
    core.blobs.delete = async (keys) => { if (calls++ === 0) throw new Error("boom"); return del(keys); };
    const keep = new Set<string>([lostHash]); // referenced although its blob is gone
    const removed = await core.store.gcBlobs(id, keep, Date.now() + 2 * 3600_000);
    expect(removed).toBe(52); // 152 unreferenced blobs: the first batch of 100 failed, the remaining 52 went through
    expect(calls).toBe(2);
  });

  test("snapshots and restore work while a blob is missing", async () => {
    const v = await core.store.createVersion(id, { label: "with missing blob" });
    expect(v.assetCount).toBe(2);
    await core.store.writeText(id, "main.typ", "changed");
    await core.store.remove(id, "images/logo.png");
    await core.store.restoreVersion(id, v.id);
    const all = await core.store.readAll(id);
    expect(all.assets["images/logo.png"]?.hash).toBe(lostHash);
    expect(all.files["main.typ"]).toContain("logo.png");
    expect(await core.store.missingAssets!(id)).toEqual(["images/logo.png"]);
  });
});
