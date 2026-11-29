import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as Y from "yjs";
import { getFiles } from "@typst-collab/shared";
import type { ChangeEvent } from "../src/context";
import { ConflictError, EditError, NotFoundError, ValidationError } from "../src/core/errors";
import { snapshotHash } from "../src/core/versions";
import { makeCore, sleep, until, type TestCore } from "./helpers";

let core: TestCore;
let id: string;
const store = () => core.store;
const alice = { name: "Alice", icon: "fox", color: "#112233", ip: "10.0.0.1" };

beforeEach(async () => {
  core = await makeCore();
  id = (await store().createProject({ name: "  My   Project ", templateId: "blank", creator: alice })).id;
});
afterEach(() => core.cleanup());

describe("projects", () => {
  test("create / list / rename / delete", async () => {
    const p = (await store().getProject(id))!;
    expect(p.id).toMatch(/^[a-z0-9]{10}$/);
    expect(p.name).toBe("My Project");
    expect(p.mainFile).toBe("main.typ");
    expect(p.lastEditor?.name).toBe("Alice");
    expect(p.fileCount).toBe(1);
    expect((await store().renameProject(id, "Renamed")).name).toBe("Renamed");
    expect((await store().listProjects()).map((x) => x.id)).toContain(id);
    await store().putAsset(id, "img/a.png", new Uint8Array([1, 2, 3]));
    await store().deleteProject(id);
    expect(await store().getProject(id)).toBeNull();
    expect(core.blobs.objects.size).toBe(0);
    await expect(store().tree(id)).rejects.toBeInstanceOf(NotFoundError);
  });

  test("templates and validation", async () => {
    const ids = store().listTemplates().map((t) => t.id);
    for (const t of ["blank", "article", "report", "cv", "letter", "slides", "lecture-notes", "homework"]) expect(ids).toContain(t);
    const rep = await store().createProject({ name: "r", templateId: "report" });
    const files = (await store().readAll(rep.id)).files;
    expect(Object.keys(files)).toContain("chapters/01-introduction.typ");
    await expect(store().createProject({ name: "x", templateId: "nope" })).rejects.toBeInstanceOf(ValidationError);
    await expect(store().createProject({ name: "   " })).rejects.toBeInstanceOf(ValidationError);
  });

  test("updatedAt and last editor bump on edits", async () => {
    const before = (await store().getProject(id))!;
    await sleep(5);
    await store().writeText(id, "main.typ", "hi", { ...alice, name: "Bob" });
    const after = (await store().getProject(id))!;
    expect(after.updatedAt).toBeGreaterThan(before.updatedAt);
    expect(after.lastEditor?.name).toBe("Bob");
  });
});

describe("text files", () => {
  test("write / read / tree", async () => {
    await store().writeText(id, "/chapters/one.typ", "= One\n");
    expect(await store().readText(id, "chapters/one.typ")).toBe("= One\n");
    expect(await store().readText(id, "nope.typ")).toBeNull();
    const tree = await store().tree(id);
    expect(tree.find((e) => e.path === "chapters")?.type).toBe("dir");
    expect(tree.find((e) => e.path === "chapters/one.typ")).toMatchObject({ type: "file", size: 6 });
  });

  test("writes apply a minimal diff so remote cursors survive", async () => {
    await store().writeText(id, "main.typ", "alpha\nbeta\ngamma\n");
    const l = core.store.docs.acquire(id);
    const t = getFiles(l.doc).get("main.typ")!;
    const rel = Y.createRelativePositionFromTypeIndex(t, 13);
    await store().writeText(id, "main.typ", "ALPHA\nbeta\ngamma\nextra\n");
    expect(Y.createAbsolutePositionFromRelativePosition(rel, l.doc)!.index).toBe(13);
    core.store.docs.release(l);
  });

  test("rejects bad paths, wrong kinds and conflicts", async () => {
    await expect(store().writeText(id, "../x.typ", "x")).rejects.toThrow();
    await expect(store().writeText(id, "pic.png", "x")).rejects.toBeInstanceOf(ValidationError);
    await store().writeText(id, "a/b.typ", "x");
    await expect(store().writeText(id, "a/b.typ/c.typ", "x")).rejects.toBeInstanceOf(ConflictError);
    await expect(store().writeText(id, "a", "x")).rejects.toThrow(); // no text extension
    await expect(store().writeText(id, "a.typ", "x".repeat(2 * 1024 * 1024 + 1))).rejects.toThrow(/limited/);
    await store().putAsset(id, "d/x.png", new Uint8Array([1]));
    await expect(store().readText(id, "d/x.png")).rejects.toBeInstanceOf(ValidationError);
    await expect(store().putAsset(id, "notes.txt", new Uint8Array([1]))).rejects.toBeInstanceOf(ValidationError);
  });

  test("editText: unique, ambiguous, replaceAll, atomic", async () => {
    await store().writeText(id, "e.typ", "one two two three");
    expect(await store().editText(id, "e.typ", [{ oldText: "one", newText: "1" }])).toBe("1 two two three");
    await expect(store().editText(id, "e.typ", [{ oldText: "two", newText: "2" }])).rejects.toThrow(/2 times/);
    await expect(store().editText(id, "e.typ", [{ oldText: "zzz", newText: "2" }])).rejects.toBeInstanceOf(EditError);
    await expect(store().editText(id, "e.typ", [{ oldText: "1", newText: "uno" }, { oldText: "missing", newText: "" }])).rejects.toBeInstanceOf(EditError);
    expect(await store().readText(id, "e.typ")).toBe("1 two two three"); // untouched by the failed batch
    expect(await store().editText(id, "e.typ", [{ oldText: "two", newText: "2", replaceAll: true }])).toBe("1 2 2 three");
    await expect(store().editText(id, "missing.typ", [{ oldText: "a", newText: "b" }])).rejects.toBeInstanceOf(NotFoundError);
  });

  test("move files and directories, main file follows", async () => {
    await store().writeText(id, "src/a.typ", "A");
    await store().writeText(id, "src/deep/b.typ", "B");
    await store().createDir(id, "src/empty");
    await store().putAsset(id, "src/p.png", new Uint8Array([9, 9]));
    await store().move(id, "src", "lib");
    const paths = (await store().tree(id)).map((e) => e.path);
    expect(paths).toEqual(expect.arrayContaining(["lib", "lib/a.typ", "lib/deep/b.typ", "lib/p.png", "lib/empty"]));
    expect(paths.some((p) => p.startsWith("src"))).toBe(false);
    expect(await store().getAssetBytes(id, "lib/p.png")).toEqual(new Uint8Array([9, 9]));
    expect(await store().readText(id, "lib/deep/b.typ")).toBe("B");
    await store().move(id, "main.typ", "lib/start.typ");
    expect((await store().getProject(id))!.mainFile).toBe("lib/start.typ");
    await expect(store().move(id, "lib/a.typ", "lib/start.typ")).rejects.toBeInstanceOf(ConflictError);
    await expect(store().move(id, "lib", "lib/inner")).rejects.toBeInstanceOf(ValidationError);
    await expect(store().move(id, "lib/a.typ", "lib/a.png")).rejects.toBeInstanceOf(ValidationError);
    await expect(store().move(id, "ghost.typ", "x.typ")).rejects.toBeInstanceOf(NotFoundError);
  });

  test("remove, mkdir, setMainFile", async () => {
    await store().writeText(id, "d/x.typ", "x");
    await store().remove(id, "d");
    expect(await store().readText(id, "d/x.typ")).toBeNull();
    await expect(store().remove(id, "d")).rejects.toBeInstanceOf(NotFoundError);
    await store().createDir(id, "empty/nested");
    expect((await store().tree(id)).map((e) => e.path)).toEqual(expect.arrayContaining(["empty", "empty/nested"]));
    await store().writeText(id, "other.typ", "x");
    await store().setMainFile(id, "other.typ");
    expect((await store().getProject(id))!.mainFile).toBe("other.typ");
    await expect(store().setMainFile(id, "nope.typ")).rejects.toBeInstanceOf(NotFoundError);
    await expect(store().setMainFile(id, "notes.md")).rejects.toBeInstanceOf(ValidationError);
  });
});

describe("assets", () => {
  test("content-addressed upload, read, range, delete", async () => {
    const data = new Uint8Array(Array.from({ length: 50 }, (_, i) => i));
    const meta = await store().putAsset(id, "fonts/f.ttf", data, "application/octet-stream");
    expect(meta).toMatchObject({ size: 50, mime: "font/ttf" });
    expect(meta.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(core.blobs.objects.has(`projects/${id}/blobs/${meta.hash}`)).toBe(true);
    expect(await store().getAssetBytes(id, "fonts/f.ttf")).toEqual(data);
    const part = await store().getAsset(id, "fonts/f.ttf", { start: 5, end: 9 });
    expect(new Uint8Array(await new Response(part!.body).arrayBuffer())).toEqual(data.slice(5, 10));
    expect(await store().getAsset(id, "nope.png")).toBeNull();
    await store().remove(id, "fonts/f.ttf");
    expect(await store().getAsset(id, "fonts/f.ttf")).toBeNull();
  });

  test("gc keeps referenced and young blobs", async () => {
    const a = await store().putAsset(id, "a.png", new Uint8Array([1]));
    const old = await store().putAsset(id, "old.png", new Uint8Array([2]));
    await store().remove(id, "old.png");
    expect(await store().gcBlobs(id, new Set([a.hash]), Date.now())).toBe(0); // too young
    expect(await store().gcBlobs(id, new Set([a.hash]), Date.now() + 2 * 3600_000)).toBe(1);
    expect(core.blobs.objects.has(`projects/${id}/blobs/${old.hash}`)).toBe(false);
    expect(core.blobs.objects.has(`projects/${id}/blobs/${a.hash}`)).toBe(true);
  });
});

describe("versions", () => {
  test("manual snapshot, restore in one transaction with pre-restore backup", async () => {
    await store().writeText(id, "main.typ", "v1");
    await store().writeText(id, "extra.typ", "keep?");
    const a = await store().putAsset(id, "a.png", new Uint8Array([1]));
    const v1 = await store().createVersion(id, { label: "first", author: alice });
    expect(v1).toMatchObject({ kind: "manual", label: "first", fileCount: 2, assetCount: 1 });

    await store().writeText(id, "main.typ", "v2");
    await store().remove(id, "extra.typ");
    await store().remove(id, "a.png");
    await store().writeText(id, "new.typ", "n");

    const events: ChangeEvent[] = [];
    const off = await store().subscribe(id, (e) => events.push(e));
    await store().restoreVersion(id, v1.id, alice);
    off();
    expect(await store().readText(id, "main.typ")).toBe("v1");
    expect(await store().readText(id, "extra.typ")).toBe("keep?");
    expect(await store().readText(id, "new.typ")).toBeNull();
    expect((await store().readAll(id)).assets["a.png"]!.hash).toBe(a.hash);
    expect(events.length).toBeGreaterThan(0);
    expect(events.filter((e) => e.kind === "text").every((e) => e.kind === "text" && e.origin === "restore")).toBe(true);

    const list = await store().listVersions(id);
    expect(list.map((v) => v.kind)).toEqual(["pre-restore", "manual"]);
    const pre = (await store().getVersion(id, list[0]!.id))!;
    expect(pre.files["main.typ"]).toBe("v2");
    expect(pre.files["new.typ"]).toBe("n");
    expect(await store().getVersion(id, "nonexistent")).toBeNull();
    await expect(store().restoreVersion(id, "nonexistent")).rejects.toBeInstanceOf(NotFoundError);
  });

  test("auto snapshots respect the 5 minute spacing, skip unchanged content, and thin", async () => {
    const l = core.store.docs.acquire(id);
    const t0 = Date.now();
    core.store.autoSnapshot(l, t0 + 1000); // < 5 min after creation
    expect(await store().listVersions(id)).toHaveLength(0);

    await sleep(5);
    await store().writeText(id, "main.typ", "changed");
    core.store.autoSnapshot(l, t0 + 6 * 60_000);
    expect((await store().listVersions(id)).map((v) => v.kind)).toEqual(["auto"]);
    core.store.autoSnapshot(l, t0 + 12 * 60_000); // nothing changed
    expect(await store().listVersions(id)).toHaveLength(1);

    // thinning: dense for 24h, hourly after; manual versions untouched
    const repo = core.store.versions;
    const snap = await store().readAll(id);
    const day = 86_400_000;
    // aligned to the start of an hour so the six snapshots always share one hourly bucket (unaligned, this failed
    // whenever the test ran in the last 5 minutes of an hour)
    const base = Math.floor((t0 - 2 * day) / 3_600_000) * 3_600_000;
    for (let i = 0; i < 6; i++) repo.insert(id, { kind: "auto", snapshot: snap }, base + i * 60_000); // same hour bucket
    repo.insert(id, { kind: "manual", snapshot: snap }, base);
    const removed = repo.thin(id, t0 + 6 * 60_000);
    expect(removed).toBe(5);
    expect((await store().listVersions(id)).filter((v) => v.kind === "manual")).toHaveLength(1);
    core.store.docs.release(l);
  });

  test("snapshot hash ignores asset timestamps", () => {
    const a = { files: { "a.typ": "x" }, assets: { "i.png": { hash: "h", size: 1, mime: "image/png", updatedAt: 1 } }, mainFile: "a.typ" };
    const b = { ...a, assets: { "i.png": { ...a.assets["i.png"], updatedAt: 99 } } };
    expect(snapshotHash(a)).toBe(snapshotHash(b));
    expect(snapshotHash(a)).not.toBe(snapshotHash({ ...a, mainFile: "b.typ" }));
  });
});

describe("workspace", () => {
  test("materializes text + assets and follows doc changes incl. deletes and renames", async () => {
    await store().writeText(id, "chapters/a.typ", "A");
    await store().putAsset(id, "img/p.png", new Uint8Array([7, 7, 7]));
    const lease = await store().acquireWorkspace(id);
    expect(readFileSync(join(lease.dir, "main.typ"), "utf8")).toContain("Untitled");
    expect(readFileSync(join(lease.dir, "chapters/a.typ"), "utf8")).toBe("A");
    expect(new Uint8Array(readFileSync(join(lease.dir, "img/p.png")))).toEqual(new Uint8Array([7, 7, 7]));

    await store().writeText(id, "chapters/a.typ", "A2");
    await store().move(id, "chapters", "parts");
    await store().remove(id, "img/p.png");
    await store().createDir(id, "emptydir");
    await lease.flush();
    expect(readFileSync(join(lease.dir, "parts/a.typ"), "utf8")).toBe("A2");
    expect(existsSync(join(lease.dir, "chapters"))).toBe(false);
    expect(existsSync(join(lease.dir, "img"))).toBe(false); // empty parent pruned
    expect(existsSync(join(lease.dir, "emptydir"))).toBe(true);

    // debounced automatic sync without flush
    await store().writeText(id, "auto.typ", "x");
    await until(() => existsSync(join(lease.dir, "auto.typ")));

    // unmanaged files (e.g. compiler output) are left alone
    writeFileSync(join(lease.dir, "out.pdf"), "pdf");
    await store().writeText(id, "auto.typ", "y");
    await lease.flush();
    expect(readFileSync(join(lease.dir, "out.pdf"), "utf8")).toBe("pdf");

    lease.release();
    lease.release(); // idempotent
  });

  test("rewriting a file never makes it disappear for readers (compile/LSP would see 'file not found')", async () => {
    await store().writeText(id, "chapters/b.typ", "v0");
    const lease = await store().acquireWorkspace(id);
    await lease.flush();
    const target = join(lease.dir, "chapters/b.typ");
    let stop = false;
    let misses = 0;
    let reads = 0;
    const reader = (async () => {
      while (!stop) {
        reads++;
        if (!existsSync(target)) misses++;
        else if (!/^v\d+$/.test(readFileSync(target, "utf8"))) misses++; // also never a partial/empty file
        await new Promise<void>((r) => setImmediate(r)); // let I/O callbacks run between checks
      }
    })();
    for (let i = 1; i <= 60; i++) {
      await store().writeText(id, "chapters/b.typ", `v${i}`);
      await lease.flush();
    }
    stop = true;
    await reader;
    expect(reads).toBeGreaterThan(100);
    expect(misses).toBe(0);
    expect(readFileSync(target, "utf8")).toBe("v60");
    lease.release();
  });

  test("leases are ref-counted; directory removed after the linger period", async () => {
    const a = await store().acquireWorkspace(id);
    const b = await store().acquireWorkspace(id);
    expect(a.dir).toBe(b.dir);
    a.release();
    await sleep(120);
    expect(existsSync(a.dir)).toBe(true);
    b.release();
    await until(() => !existsSync(a.dir));
    const c = await store().acquireWorkspace(id); // re-materializes cleanly
    expect(existsSync(join(c.dir, "main.typ"))).toBe(true);
    c.release();
  });

  test("never writes outside the workspace, even for hostile Yjs state", async () => {
    const l = core.store.docs.acquire(id);
    l.doc.transact(() => {
      const files = getFiles(l.doc);
      files.set("../../evil.typ", new Y.Text("pwn"));
      files.set("/abs.typ", new Y.Text("pwn"));
      files.set("a/../../b.typ", new Y.Text("pwn"));
      files.set("ok.typ", new Y.Text("fine"));
    }, "client");
    const lease = await store().acquireWorkspace(id);
    expect(readFileSync(join(lease.dir, "ok.typ"), "utf8")).toBe("fine");
    expect(existsSync(join(lease.dir, "..", "evil.typ"))).toBe(false);
    expect(existsSync(join(core.dir, "evil.typ"))).toBe(false);
    expect(existsSync("/abs.typ")).toBe(false);
    expect(readdirSync(lease.dir).sort()).toEqual(["main.typ", "ok.typ"]);
    lease.release();
    core.store.docs.release(l);
  });

  test("a missing blob is skipped without breaking other files", async () => {
    const m = await store().putAsset(id, "x.png", new Uint8Array([1]));
    core.blobs.objects.delete(`projects/${id}/blobs/${m.hash}`);
    const lease = await store().acquireWorkspace(id);
    expect(existsSync(join(lease.dir, "main.typ"))).toBe(true);
    await store().writeText(id, "z.typ", "z");
    await lease.flush();
    expect(existsSync(join(lease.dir, "z.typ"))).toBe(true);
    expect(existsSync(join(lease.dir, "x.png"))).toBe(false);
    lease.release();
  });
});

describe("persistence", () => {
  test("Yjs state survives a restart (update log + compaction)", async () => {
    const dir = core.dir;
    await store().writeText(id, "main.typ", "persisted content");
    for (let i = 0; i < 20; i++) await store().writeText(id, "main.typ", `persisted content ${i}`);
    await sleep(150); // idle: log compacted into a single row, doc evicted
    const rows = core.db.query<{ n: number }, [string]>("SELECT count(*) AS n FROM yjs_updates WHERE project_id = ?").get(id)!.n;
    expect(rows).toBe(1);
    core.store.close();
    const again = await makeCore({ dir, blobs: core.blobs });
    expect(await again.store.readText(id, "main.typ")).toBe("persisted content 19");
    expect((await again.store.getProject(id))!.name).toBe("My Project");
    again.cleanup();
  });
});
