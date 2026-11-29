/**
 * Exercises the real S3 implementation against a live S3-compatible server (MinIO).
 *   S3_E2E_ENDPOINT=http://localhost:9100 [S3_E2E_KEY=minioadmin S3_E2E_SECRET=minioadmin] bun test test/s3.e2e.test.ts
 * Skipped when S3_E2E_ENDPOINT is not set.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { S3BlobStore } from "../src/core/blobstore";
import { makeCore, type TestCore } from "./helpers";

const endpoint = process.env.S3_E2E_ENDPOINT;
const d = endpoint ? describe : describe.skip;

d("S3 blob store (live server)", () => {
  const bucket = `e2e-${Date.now().toString(36)}`;
  const cfg = { endpoint: endpoint!, region: "us-east-1", bucket, accessKeyId: process.env.S3_E2E_KEY ?? "minioadmin", secretAccessKey: process.env.S3_E2E_SECRET ?? "minioadmin", forcePathStyle: true };
  const s3 = new S3BlobStore(cfg);
  let core: TestCore | undefined;
  afterAll(() => core?.cleanup());

  test("creates the bucket (idempotently) and round-trips objects, ranges, listing and deletes", async () => {
    await s3.ready(5);
    await s3.ready(5); // already exists
    const data = new Uint8Array(Array.from({ length: 5000 }, (_, i) => i % 251));
    await s3.put("projects/p1/blobs/aaa", data, "image/png");
    await s3.put("projects/p1/blobs/bbb", new Uint8Array([1]));
    expect(await s3.getBytes("projects/p1/blobs/aaa")).toEqual(data);
    expect(await s3.getBytes("projects/p1/blobs/missing")).toBeNull();
    expect(await s3.get("projects/p1/blobs/missing")).toBeNull();
    const part = await s3.get("projects/p1/blobs/aaa", { start: 100, end: 199 });
    expect(new Uint8Array(await new Response(part!).arrayBuffer())).toEqual(data.slice(100, 200));
    const listed = await s3.list("projects/p1/");
    expect(listed.map((o) => o.key).sort()).toEqual(["projects/p1/blobs/aaa", "projects/p1/blobs/bbb"]);
    expect(listed.find((o) => o.key.endsWith("aaa"))!.size).toBe(5000);
    await s3.delete(["projects/p1/blobs/aaa", "projects/p1/blobs/bbb", "projects/p1/blobs/never-existed"]);
    expect(await s3.list("projects/p1/")).toEqual([]);
  });

  test("end to end: asset upload through REST, ranged download, workspace materialization, project delete", async () => {
    core = await makeCore({ blobs: s3 });
    const p = await core.store.createProject({ name: "s3" });
    const bytes = new Uint8Array(Array.from({ length: 3000 }, (_, i) => (i * 13) % 256));
    const up = await core.app.request(`/api/projects/${p.id}/assets/img/x.png`, { method: "PUT", headers: { "content-type": "image/png" }, body: bytes });
    expect(up.status).toBe(200);
    const r = await core.app.request(`/api/projects/${p.id}/assets/img/x.png`, { headers: { range: "bytes=1000-1999" } });
    expect(r.status).toBe(206);
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(bytes.slice(1000, 2000));
    const lease = await core.store.acquireWorkspace(p.id);
    expect(new Uint8Array(await Bun.file(`${lease.dir}/img/x.png`).arrayBuffer())).toEqual(bytes);
    lease.release();
    expect((await s3.list(`projects/${p.id}/`)).length).toBe(1);
    await core.store.deleteProject(p.id);
    expect(await s3.list(`projects/${p.id}/`)).toEqual([]);
  });

  test("ready() fails clearly when the endpoint is unreachable", async () => {
    const bad = new S3BlobStore({ ...cfg, endpoint: "http://127.0.0.1:1" });
    await expect(bad.ready(2)).rejects.toThrow(/S3 storage unavailable/);
  }, 10_000);
});
