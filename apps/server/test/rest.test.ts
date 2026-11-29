import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unzipSync, zipSync, strToU8 } from "fflate";
import { mountPackages } from "../src/core/packages";
import { Hono } from "hono";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBuildId } from "../src/core/rest";
import { makeCore, type TestCore } from "./helpers";

let core: TestCore;
beforeAll(async () => { core = await makeCore(); });
afterAll(() => core.cleanup());

const call = (path: string, init?: RequestInit) => core.app.request(path, init);
const headers = { "x-collab-name": encodeURIComponent("Tester"), "x-collab-icon": "fox", "x-collab-color": "#123456", "x-real-ip": "10.9.8.7" };
const jsonReq = (method: string, body: unknown) => ({ method, headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) });
async function mk(name = "P", templateId?: string) {
  const r = await call("/api/projects", jsonReq("POST", { name, templateId }));
  expect(r.status).toBe(201);
  return (await r.json()) as { id: string; name: string; mainFile: string; lastEditor: { name: string; ip: string } };
}

describe("meta endpoints", () => {
  test("health, session, config", async () => {
    expect(await (await call("/api/health")).json()).toMatchObject({ ok: true, version: expect.any(String) });
    const s = await (await call("/api/session", { headers })).json();
    expect(s.identity).toMatchObject({ ip: "10.9.8.7", kind: "human" });
    expect(s.identity.name).toBeTruthy();
    const cfg = await (await call("/api/config", { headers: { host: "typst.lan:3000" } })).json();
    expect(cfg).toMatchObject({ publicUrl: "http://typst.lan:3000", mcpUrl: "http://typst.lan:3000/mcp", version: expect.any(String) });
    expect(cfg.typstVersion === null || typeof cfg.typstVersion === "string").toBe(true);
  });
});

describe("build identity", () => {
  test("health reports build: null without a web dist, and keeps its other fields", async () => {
    expect(await (await call("/api/health")).json()).toMatchObject({ ok: true, version: expect.any(String), build: null });
  });
  test("build-id.txt is read, trimmed; missing or empty is null", () => {
    const dist = mkdtempSync(join(tmpdir(), "typst-collab-build-"));
    try {
      expect(readBuildId(dist)).toBeNull();
      writeFileSync(join(dist, "build-id.txt"), "20261129-ab12cd\n");
      expect(readBuildId(dist)).toBe("20261129-ab12cd");
      writeFileSync(join(dist, "build-id.txt"), "  \n");
      expect(readBuildId(dist)).toBeNull();
      expect(readBuildId(null)).toBeNull();
    } finally { rmSync(dist, { recursive: true, force: true }); }
  });
  test("health serves the build of the configured dist", async () => {
    const dist = mkdtempSync(join(tmpdir(), "typst-collab-build-"));
    writeFileSync(join(dist, "build-id.txt"), "build-xyz");
    const c = await makeCore({ config: { ...core.config, dataDir: join(dist, "data"), webDistDir: dist } });
    try { expect(await (await c.app.request("/api/health")).json()).toMatchObject({ build: "build-xyz" }); }
    finally { c.cleanup(); rmSync(dist, { recursive: true, force: true }); }
  });
});

describe("projects + files", () => {
  test("CRUD with identity attribution", async () => {
    const p = await mk("Thesis", "article");
    expect(p.lastEditor).toMatchObject({ name: "Tester", ip: "10.9.8.7" });
    expect((await (await call("/api/templates")).json()).length).toBeGreaterThanOrEqual(6);
    expect((await (await call("/api/projects")).json()).some((x: { id: string }) => x.id === p.id)).toBe(true);

    const patched = await call(`/api/projects/${p.id}`, jsonReq("PATCH", { name: "Dissertation" }));
    expect((await patched.json()).name).toBe("Dissertation");

    const put = await call(`/api/projects/${p.id}/files/notes/todo.md`, { method: "PUT", headers, body: "# todo\nünï" });
    expect(await put.json()).toMatchObject({ ok: true, size: 12 });
    const got = await call(`/api/projects/${p.id}/files/notes/todo.md`);
    expect(got.headers.get("content-type")).toContain("text/plain");
    expect(await got.text()).toBe("# todo\nünï");
    // percent-encoded names
    await call(`/api/projects/${p.id}/files/my%20file.typ`, { method: "PUT", headers, body: "x" });
    const tree = await (await call(`/api/projects/${p.id}/tree`)).json();
    expect(tree.map((e: { path: string }) => e.path)).toEqual(expect.arrayContaining(["main.typ", "notes", "notes/todo.md", "my file.typ", "refs.bib"]));

    expect((await call(`/api/projects/${p.id}/move`, jsonReq("POST", { from: "notes", to: "docs" }))).status).toBe(200);
    expect((await call(`/api/projects/${p.id}/dirs`, jsonReq("POST", { path: "figs" }))).status).toBe(201);
    expect((await call(`/api/projects/${p.id}/files/docs/todo.md`, { method: "DELETE", headers })).status).toBe(200);
    expect((await call(`/api/projects/${p.id}/files/docs/todo.md`)).status).toBe(404);

    expect((await call(`/api/projects/${p.id}`, { method: "DELETE" })).status).toBe(200);
    expect((await call(`/api/projects/${p.id}`)).status).toBe(404);
  });

  test("error shapes", async () => {
    const p = await mk();
    const shape = async (r: Response, status: number, code: string) => {
      expect(r.status).toBe(status);
      const b = await r.json();
      expect(b.error.code).toBe(code);
      expect(typeof b.error.message).toBe("string");
    };
    await shape(await call("/api/projects/zzzzzzzzzz"), 404, "not_found");
    await shape(await call("/api/nope"), 404, "not_found");
    await shape(await call("/api/projects", { method: "POST", headers, body: "not json" }), 400, "invalid_request");
    await shape(await call("/api/projects", jsonReq("POST", { name: "" })), 400, "invalid_request");
    await shape(await call("/api/projects", jsonReq("POST", { name: "x", templateId: "nope" })), 400, "invalid_request");
    await shape(await call(`/api/projects/${p.id}/files/..%2F..%2Fetc%2Fpasswd.typ`, { method: "PUT", body: "x" }), 400, "invalid_path");
    await shape(await call(`/api/projects/${p.id}/files/%E0%A4%A`, { method: "PUT", body: "x" }), 400, "invalid_request");
    await shape(await call(`/api/projects/${p.id}/files/a.png`, { method: "PUT", body: "x" }), 400, "invalid_request");
    await shape(await call(`/api/projects/${p.id}/files/bad.typ`, { method: "PUT", body: new Uint8Array([0xff, 0xfe, 0xfd]) }), 400, "invalid_request");
    await shape(await call(`/api/projects/${p.id}/move`, jsonReq("POST", { from: "main.typ", to: "main.typ2" })), 400, "invalid_request");
    await shape(await call(`/api/projects/${p.id}/move`, jsonReq("POST", { from: "ghost.typ", to: "x.typ" })), 404, "not_found");
    await call(`/api/projects/${p.id}/files/a.typ`, { method: "PUT", body: "1" });
    await shape(await call(`/api/projects/${p.id}/move`, jsonReq("POST", { from: "a.typ", to: "main.typ" })), 409, "conflict");
    await shape(await call(`/api/projects/${p.id}/files/big.typ`, { method: "PUT", body: "x".repeat(2 * 1024 * 1024 + 1) }), 413, "payload_too_large");
    await shape(await call(`/api/projects/${p.id}/versions/none`), 404, "not_found");
    await shape(await call(`/api/projects/${p.id}`, jsonReq("PATCH", {})), 400, "invalid_request");
    await shape(await call("/api/packages/preview/..%2Fetc.tar.gz"), 400, "invalid_request");
  });
});

describe("assets", () => {
  test("upload (raw + multipart), ETag, Range, 304", async () => {
    const p = await mk();
    const bytes = new Uint8Array(Array.from({ length: 200 }, (_, i) => i));
    const up = await call(`/api/projects/${p.id}/assets/img/dot.png`, { method: "PUT", headers: { ...headers, "content-type": "image/png" }, body: bytes });
    const meta = await up.json();
    expect(meta).toMatchObject({ size: 200, mime: "image/png" });

    const full = await call(`/api/projects/${p.id}/assets/img/dot.png`);
    expect(full.headers.get("etag")).toBe(`"${meta.hash}"`);
    expect(full.headers.get("accept-ranges")).toBe("bytes");
    expect(full.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await full.arrayBuffer())).toEqual(bytes);

    const r = await call(`/api/projects/${p.id}/assets/img/dot.png`, { headers: { range: "bytes=10-19" } });
    expect(r.status).toBe(206);
    expect(r.headers.get("content-range")).toBe("bytes 10-19/200");
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(bytes.slice(10, 20));
    expect((await call(`/api/projects/${p.id}/assets/img/dot.png`, { headers: { range: "bytes=500-" } })).status).toBe(416);
    expect((await call(`/api/projects/${p.id}/assets/img/dot.png`, { headers: { "if-none-match": `"${meta.hash}"` } })).status).toBe(304);
    expect((await call(`/api/projects/${p.id}/assets/missing.png`)).status).toBe(404);

    const form = new FormData();
    form.set("file", new File([bytes], "x.jpg", { type: "image/jpeg" }));
    const m2 = await (await call(`/api/projects/${p.id}/assets/photo.jpg`, { method: "PUT", body: form })).json();
    expect(m2).toMatchObject({ size: 200, mime: "image/jpeg", hash: meta.hash });

    const svg = await call(`/api/projects/${p.id}/assets/logo.svg`, { method: "PUT", headers: { "content-type": "image/svg+xml" }, body: "<svg/>" });
    expect(svg.status).toBe(200);
    expect((await call(`/api/projects/${p.id}/assets/logo.svg`)).headers.get("content-security-policy")).toContain("sandbox");
  });

  test("blobs by hash: live or versioned only", async () => {
    const p = await mk();
    const other = await mk("Other");
    const a = new Uint8Array([1, 2, 3, 4]);
    const meta = await (await call(`/api/projects/${p.id}/assets/a.png`, { method: "PUT", headers: { ...headers, "content-type": "image/png" }, body: a })).json();
    const live = await call(`/api/projects/${p.id}/blobs/${meta.hash}`);
    expect(live.status).toBe(200);
    expect(new Uint8Array(await live.arrayBuffer())).toEqual(a);
    expect((await call(`/api/projects/${other.id}/blobs/${meta.hash}`)).status).toBe(404); // not referenced there
    expect((await call(`/api/projects/${p.id}/blobs/not-a-hash`)).status).toBe(404);
    await call(`/api/projects/${p.id}/versions`, jsonReq("POST", { label: "with a" }));
    await call(`/api/projects/${p.id}/assets/a.png`, { method: "PUT", headers: { ...headers, "content-type": "image/png" }, body: new Uint8Array([9, 9]) });
    const old = await call(`/api/projects/${p.id}/blobs/${meta.hash}`); // replaced live, still in the version
    expect(new Uint8Array(await old.arrayBuffer())).toEqual(a);
  });
});

describe("versions", () => {
  test("snapshot, list, fetch, restore", async () => {
    const p = await mk();
    await call(`/api/projects/${p.id}/files/main.typ`, { method: "PUT", body: "one" });
    const v = await (await call(`/api/projects/${p.id}/versions`, jsonReq("POST", { label: "v1" }))).json();
    expect(v).toMatchObject({ kind: "manual", label: "v1" });
    await call(`/api/projects/${p.id}/files/main.typ`, { method: "PUT", body: "two" });
    expect((await (await call(`/api/projects/${p.id}/versions/${v.id}`)).json()).files["main.typ"]).toBe("one");
    expect((await call(`/api/projects/${p.id}/versions/${v.id}/restore`, { method: "POST", headers })).status).toBe(200);
    expect(await (await call(`/api/projects/${p.id}/files/main.typ`)).text()).toBe("one");
    expect((await (await call(`/api/projects/${p.id}/versions`)).json()).map((x: { kind: string }) => x.kind)).toEqual(["pre-restore", "manual"]);
    expect((await call(`/api/projects/${p.id}/versions`, { method: "POST", headers })).status).toBe(201); // body optional
  });
});

describe("zip", () => {
  test("export then import round-trips text and assets", async () => {
    const p = await mk("Round Trip ✓", "report");
    const img = new Uint8Array(Array.from({ length: 1000 }, (_, i) => (i * 7) % 256));
    await call(`/api/projects/${p.id}/assets/figs/a.png`, { method: "PUT", headers: { ...headers, "content-type": "image/png" }, body: img });
    await call(`/api/projects/${p.id}/files/data/umlaut-ä.csv`, { method: "PUT", body: "a,b\n1,2\n" });

    const exp = await call(`/api/projects/${p.id}/export.zip`);
    expect(exp.headers.get("content-type")).toBe("application/zip");
    expect(exp.headers.get("content-disposition")).toContain("Round%20Trip%20%E2%9C%93.zip");
    const zipBytes = new Uint8Array(await exp.arrayBuffer());
    const entries = unzipSync(zipBytes);
    expect(Object.keys(entries)).toEqual(expect.arrayContaining(["main.typ", "lib.typ", "chapters/01-introduction.typ", "figs/a.png", "data/umlaut-ä.csv"]));
    expect(entries["figs/a.png"]).toEqual(img);

    const form = new FormData();
    form.set("file", new File([zipBytes], "Round Trip.zip"));
    const imp = await call("/api/projects/import", { method: "POST", headers, body: form });
    expect(imp.status).toBe(201);
    const q = await imp.json();
    expect(q.name).toBe("Round Trip");
    expect(q.mainFile).toBe("main.typ");
    const a = (await (await call(`/api/projects/${p.id}/tree`)).json()) as { path: string; type: string }[];
    const b = (await (await call(`/api/projects/${q.id}/tree`)).json()) as { path: string; type: string }[];
    expect(b.map((e) => `${e.type}:${e.path}`)).toEqual(a.map((e) => `${e.type}:${e.path}`));
    const imgBack = new Uint8Array(await (await call(`/api/projects/${q.id}/assets/figs/a.png`)).arrayBuffer());
    expect(imgBack).toEqual(img);
    expect((await (await call(`/api/projects/${q.id}/versions`)).json())[0].kind).toBe("import");
  });

  test("import strips a wrapping folder, skips junk, picks a main file; rejects garbage", async () => {
    const zip = zipSync({
      "mydoc/thesis.typ": strToU8("= Hi"),
      "mydoc/refs.bib": strToU8("@book{a}"),
      "mydoc/__MACOSX/._x": strToU8("junk"),
      "mydoc/.DS_Store": strToU8("junk"),
      "mydoc/img/pic.png": new Uint8Array([1, 2]),
      "mydoc/bad.typ": new Uint8Array([0xff, 0xfe]),
    });
    const r = await call("/api/projects/import?name=Wrapped", { method: "POST", headers: { "content-type": "application/zip" }, body: zip });
    expect(r.status).toBe(201);
    const q = await r.json();
    expect(q).toMatchObject({ name: "Wrapped", mainFile: "thesis.typ" });
    expect(q.skipped).toEqual(["mydoc/bad.typ"]);
    const paths = ((await (await call(`/api/projects/${q.id}/tree`)).json()) as { path: string }[]).map((e) => e.path);
    expect(paths).toEqual(["img", "img/pic.png", "refs.bib", "thesis.typ"]);

    const bad = await call("/api/projects/import", { method: "POST", headers: { "content-type": "application/zip" }, body: "not a zip" });
    expect(bad.status).toBe(400);
    expect((await (await call("/api/projects")).json()).some((x: { name: string }) => x.name === "Imported project")).toBe(false); // nothing half-created
  });
});

describe("package proxy", () => {
  test("streams from upstream once, then serves from disk cache; index cached", async () => {
    let hits = 0;
    const upstream = Bun.serve({
      port: 0,
      fetch(req) {
        hits++;
        const u = new URL(req.url);
        if (u.pathname === "/preview/index.json") return Response.json([{ name: "demo", version: "0.1.0" }]);
        if (u.pathname === "/preview/demo-0.1.0.tar.gz") return new Response(new Uint8Array([0x1f, 0x8b, 1, 2, 3]));
        return new Response("nope", { status: 404 });
      },
    });
    try {
      const app = new Hono();
      app.onError((e, c) => c.json({ error: { message: e.message, status: (e as { status?: number }).status } }, ((e as { status?: number }).status ?? 500) as 404));
      mountPackages(app, { packageCacheDir: `${core.dir}/pkgcache` }, fetch, `http://localhost:${upstream.port}/preview`);
      const a = await app.request("/api/packages/preview/demo-0.1.0.tar.gz");
      expect(a.status).toBe(200);
      expect(a.headers.get("cache-control")).toContain("immutable");
      expect(new Uint8Array(await a.arrayBuffer())).toEqual(new Uint8Array([0x1f, 0x8b, 1, 2, 3]));
      await app.request("/api/packages/preview/demo-0.1.0.tar.gz");
      expect(hits).toBe(1);
      const idx = await app.request("/api/packages/index.json");
      expect(await idx.json()).toEqual([{ name: "demo", version: "0.1.0" }]);
      await app.request("/api/packages/index.json");
      expect(hits).toBe(2);
      expect((await app.request("/api/packages/preview/ghost-1.0.0.tar.gz")).status).toBe(404);
      expect((await app.request("/api/packages/preview/..%2Fevil-1.0.0.tar.gz")).status).toBe(400);
      expect((await app.request("/api/packages/preview/Demo-1.0.0.tar.gz")).status).toBe(400);
    } finally {
      upstream.stop(true);
    }
  });
});
