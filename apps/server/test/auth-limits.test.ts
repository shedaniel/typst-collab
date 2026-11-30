import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import * as authProtocol from "y-protocols/auth";
import * as decoding from "lib0/decoding";
import { strToU8, zipSync } from "fflate";
import { getAuthors, getFiles } from "@typst-collab/shared";
import { serve } from "../src/core/app";
import { parseZip } from "../src/core/zip";
import { wsTuning } from "../src/auth/ws";
import { typstBinary } from "../src/compile/testing/config";
import { downloadUrl, FetchError, ipBlocked } from "../src/mcp/safe-fetch";
import { makeAccounts, makeGuest, PASSWORD, seedProject, seedUsers, type AccountsCore } from "./auth-helpers";
import { makeCore, sleep, until } from "./helpers";

// CPU-starved CI machines: websocket round trips, argon2 and typst can take seconds, not milliseconds
setDefaultTimeout(30_000);

const cleanups: (() => void)[] = [];
const track = <T extends { cleanup(): void }>(c: T) => (cleanups.push(() => c.cleanup()), c);
afterEach(() => { for (const c of cleanups.splice(0).reverse()) c(); wsTuning.recheckMs = 10_000; wsTuning.messageRecheckMs = 2000; wsTuning.noticeEveryMs = 5000; });

const KB = 1000;
const blob = (n: number) => crypto.getRandomValues(new Uint8Array(n)); // distinct content: never deduplicated
const put = (core: AccountsCore, who: string | null, pid: string, name: string, body: BodyInit, headers: Record<string, string> = {}) =>
  core.as(who, `/api/projects/${pid}/assets/${name}`, { method: "PUT", body, headers: { "content-type": "application/octet-stream", ...headers } });
const err = async (r: Response) => ((await r.json()) as { error: { code: string; message: string; details?: Record<string, unknown> } }).error;

async function setup(env: Record<string, string> = {}, o: Parameters<typeof makeAccounts>[0] = {}) {
  const core = track(await makeAccounts({ modules: false, ...o, env }));
  await seedUsers(core);
  return core;
}
/** alice owns a fresh empty project; her storage limit is `limit` bytes. */
async function owned(core: AccountsCore, limit: number | null, name = "quota") {
  if (limit !== null) core.db.query("UPDATE users SET storage_quota_bytes = ? WHERE username = 'alice'").run(limit);
  const p = await (await core.as("alice", "/api/projects", { json: { name } })).json();
  return p.id as string;
}
const usageOf = async (core: AccountsCore, pid: string) => (await core.as("alice", `/api/projects/${pid}/usage`)).json();

describe("usage accounting", () => {
  test("assets once per unique hash, text bytes in UTF-8, versions, deletes, agent writes, all kept current", async () => {
    const core = await setup();
    const pid = await owned(core, null);
    const base = (await usageOf(core, pid)) as { textBytes: number; assetBytes: number; versionBytes: number };
    const same = blob(5000), other = blob(3000);
    for (const name of ["a.dat", "b.dat"]) expect((await put(core, "alice", pid, name, same)).status).toBe(200); // same bytes twice
    expect((await put(core, "alice", pid, "c.dat", other)).status).toBe(200);
    let u = await usageOf(core, pid);
    expect(u.assetBytes).toBe(8000); // 5000 once + 3000
    expect(u.fileCount).toBe(base.textBytes > 0 ? 4 : 3); // main.typ + 3 assets
    await core.store.writeText(pid, "notes.typ", "héllo wörld\n"); // 2 multi-byte characters
    u = await usageOf(core, pid);
    expect(u.textBytes).toBe(base.textBytes + Buffer.byteLength("héllo wörld\n"));
    // an agent writes
    await core.store.writeText(pid, "agent.typ", "x".repeat(100), { name: "Bot (agent)", icon: "robot", color: "#000000", kind: "agent" });
    u = await usageOf(core, pid);
    expect(u.textBytes).toBe(base.textBytes + Buffer.byteLength("héllo wörld\n") + 100);
    expect(u.versionBytes).toBeGreaterThan(0); // the agent baseline snapshot
    // a version keeps a deleted asset alive: its bytes move from assets to versions
    const v = await core.store.createVersion(pid, { label: "keep", author: { name: "a", icon: "fox", color: "#000000" } });
    const withVersion = (await usageOf(core, pid)).versionBytes;
    await core.store.remove(pid, "c.dat");
    u = await usageOf(core, pid);
    expect(u.assetBytes).toBe(5000);
    expect(u.versionBytes).toBe(withVersion + 3000); // the blob only the version references
    // removing the versions releases it
    for (const x of await core.store.listVersions(pid)) core.store.versions.remove(pid, x.id);
    u = await usageOf(core, pid);
    expect(u.versionBytes).toBe(0);
    expect(v.id).toBeTruthy();
    // delete everything: only the template text remains
    await core.store.remove(pid, "a.dat"); await core.store.remove(pid, "b.dat");
    expect((await usageOf(core, pid)).assetBytes).toBe(0);
    // an edit through the websocket path (a client-origin transaction) is counted as well
    const l = core.store.docs.acquire(pid);
    const before = (await usageOf(core, pid)).textBytes;
    l.doc.transact(() => getFiles(l.doc).get("main.typ")!.insert(0, "0123456789"), {});
    core.store.docs.release(l);
    expect((await usageOf(core, pid)).textBytes).toBe(before + 10);
  });

  test("owner usage is the sum over the owner's projects; account usage, admin overview and per-user usage report it", async () => {
    const core = await setup();
    const a = await owned(core, null, "alpha"), b = await owned(core, null, "beta");
    await put(core, "alice", a, "a.dat", blob(4000));
    await put(core, "alice", b, "b.dat", blob(1000));
    const acc = await (await core.as("alice", "/api/account/usage")).json();
    const ua = await usageOf(core, a), ub = await usageOf(core, b);
    expect(acc.usedBytes).toBe(ua.totalBytes + ub.totalBytes);
    expect(acc.projects).toEqual({ count: 2, max: null });
    expect(acc.limitBytes).toBe(1024 * 1024 * 1024); // default 1 GiB
    expect(acc.level).toBe("ok");
    expect(acc.byProject.map((p: { name: string }) => p.name)).toEqual(["alpha", "beta"]); // largest first
    expect(acc.limits).toEqual({ maxUploadBytes: 100 * 1024 * 1024, maxFilesPerProject: 500, maxProjectBytes: null, maxDocBytes: 64 * 1024 * 1024 });
    // admin overview
    core.auth.access.setMember(a, core.ids.eve!, "editor", null, Date.now());
    const sh = await core.as("alice", `/api/projects/${a}/shares`, { json: { role: "viewer" } });
    expect(sh.status).toBe(201);
    const ov = await (await core.as("admin", "/api/admin/projects?sort=size&q=alpha")).json();
    expect(ov.total).toBe(1);
    expect(ov.projects[0]).toMatchObject({ id: a, name: "alpha", ownerId: core.ids.alice, ownerName: "alice", assetBytes: 4000, fileCount: 2, memberCount: 1, linkCount: 1 });
    expect(ov.projects[0].totalBytes).toBe(ua.totalBytes);
    const all = (await (await core.as("admin", "/api/admin/projects?sort=size")).json()).projects as { id: string }[];
    expect(all.slice(0, 2).map((p) => p.id)).toEqual([a, b]);
    expect((await core.as("admin", "/api/admin/projects?sort=bogus")).status).toBe(400);
    expect((await core.as("admin", "/api/admin/projects?q=beta&sort=name")).status).toBe(200);
    const users = (await (await core.as("admin", "/api/admin/users")).json()) as { username: string; usedBytes: number; effectiveStorageBytes: number | null; projectCount: number }[];
    expect(users.find((u) => u.username === "alice")).toMatchObject({ usedBytes: acc.usedBytes, effectiveStorageBytes: 1024 * 1024 * 1024, projectCount: 2 });
    expect(users.find((u) => u.username === "admin")!.effectiveStorageBytes).toBeNull(); // admins are unlimited
    expect((await core.as("alice", "/api/admin/projects")).status).toBe(403);
    expect((await core.as("eve", `/api/projects/${a}/usage`)).status).toBe(403); // owner or admin only
    expect((await core.as("admin", `/api/projects/${a}/usage`)).status).toBe(200);
  });

  test("a drifted or missing row is repaired by the recompute (admin-triggered, per project and for everything)", async () => {
    const core = await setup();
    const pid = await owned(core, null);
    await put(core, "alice", pid, "a.dat", blob(2000));
    const real = await usageOf(core, pid);
    core.db.query("UPDATE project_usage SET asset_bytes = 0, text_bytes = 0, version_bytes = 0 WHERE project_id = ?").run(pid);
    expect((await usageOf(core, pid)).totalBytes).toBe(0);
    const r = await core.as("admin", "/api/admin/usage/recompute", { json: { projectId: pid } });
    expect((await r.json()).usage.totalBytes).toBe(real.totalBytes);
    core.db.query("DELETE FROM project_usage").run(); // e.g. the table was introduced after the projects
    const all = await core.as("admin", "/api/admin/usage/recompute", { json: {} });
    expect((await all.json()).scheduled).toBeGreaterThanOrEqual(1);
    await core.store.usage.idle();
    expect((await usageOf(core, pid)).totalBytes).toBe(real.totalBytes);
    expect(core.auth.audit.list({ kind: "usage_recompute" }).length).toBe(2);
    expect((await core.as("alice", "/api/admin/usage/recompute", { json: {} })).status).toBe(403);
  });

  test("clone and ZIP import are accounted like any other project", async () => {
    const core = await setup();
    const pid = await owned(core, null);
    await put(core, "alice", pid, "a.dat", blob(7000));
    const copy = await (await core.as("alice", `/api/projects/${pid}/clone`, { json: {} })).json();
    expect((await usageOf(core, copy.id)).assetBytes).toBe(7000);
    const zip = zipSync({ "main.typ": strToU8("= hi"), "img/x.dat": blob(1234) });
    const imp = await core.as("alice", "/api/projects/import?name=z", { method: "POST", body: zip, headers: { "content-type": "application/zip" } });
    const id = (await imp.json()).id;
    const u = await usageOf(core, id);
    expect(u.assetBytes).toBe(1234);
    expect(u.textBytes).toBe(4);
    expect(u.versionBytes).toBeGreaterThan(0); // the "import" snapshot
  });
});

describe("storage quota: 100 % soft lock, 110 % hard lock", () => {
  test("uploads, imports, copies, new projects and versions are refused at 100 %; text edits go on until 110 %", async () => {
    const LIMIT = 100_000;
    const core = await setup();
    const pid = await owned(core, LIMIT);
    core.auth.access.setMember(pid, core.ids.eve!, "editor", null, Date.now());
    const g = makeGuest(core, pid, "editor");
    expect((await put(core, "alice", pid, "a.dat", blob(40 * KB))).status).toBe(200);
    expect((await put(core, "alice", pid, "b.dat", blob(40 * KB))).status).toBe(200);
    // would cross the limit: refused with who/what/how much
    const over = await put(core, "alice", pid, "c.dat", blob(30 * KB));
    const e = await err(over);
    expect([over.status, e.code]).toEqual([413, "quota_exceeded"]);
    expect(e.details).toMatchObject({ level: "soft", limitBytes: LIMIT, isOwner: true, owner: { displayName: "alice" } });
    expect(e.details!.usedBytes).toBeGreaterThan(80 * KB);
    expect(e.message).toContain("Your storage is full");
    // fill it to 100 %+
    expect((await put(core, "alice", pid, "d.dat", blob(19 * KB))).status).toBe(200);
    // text may take the account past 100 % (only uploads are checked against the limit up front)
    expect((await core.as("alice", `/api/projects/${pid}/files/t0.typ`, { method: "PUT", body: "x".repeat(1500), headers: { "content-type": "text/plain" } })).status).toBe(200);
    const soft = await core.as("alice", "/api/account/usage");
    expect(await soft.json()).toMatchObject({ level: "soft" });
    for (const [label, res] of [
      ["upload", await put(core, "alice", pid, "e.dat", blob(10))],
      ["new project", await core.as("alice", "/api/projects", { json: { name: "another" } })],
      ["import", await core.as("alice", "/api/projects/import?name=z", { method: "POST", body: zipSync({ "main.typ": strToU8("x") }), headers: { "content-type": "application/zip" } })],
      ["clone", await core.as("alice", `/api/projects/${pid}/clone`, { json: {} })],
      ["version", await core.as("alice", `/api/projects/${pid}/versions`, { json: { label: "v" } })],
    ] as const) { const x = await err(res); expect([label, res.status, x.code]).toEqual([label, 413, "quota_exceeded"]); }
    // collaborators are told that the OWNER is out of space
    const byEve = await put(core, "eve", pid, "f.dat", blob(10));
    const ee = await err(byEve);
    expect([byEve.status, ee.code, ee.details!.isOwner]).toEqual([413, "quota_exceeded", false]);
    expect(ee.message).toContain("owner of this project (alice)");
    const byGuest = await core.as(null, `/api/projects/${pid}/assets/g.dat`, { method: "PUT", body: blob(10), headers: { cookie: g.cookie, "content-type": "application/octet-stream" } });
    expect((await err(byGuest)).message).toContain("owner of this project (alice)");
    // text edits continue below 110 %: grow to ~108 %
    const grow = (who: string, name: string, n: number) => core.as(who, `/api/projects/${pid}/files/${name}`, { method: "PUT", body: "x".repeat(n), headers: { "content-type": "text/plain" } });
    expect((await grow("alice", "t1.typ", 8000)).status).toBe(200);
    expect((await grow("eve", "t2.typ", 100)).status).toBe(200);
    // 110 %: reached by writing more text; from then on content cannot grow ...
    expect((await grow("alice", "t3.typ", 2000)).status).toBe(200);
    const hard = await grow("alice", "t4.typ", 100);
    const he = await err(hard);
    expect([hard.status, he.code, he.details!.level]).toEqual([413, "quota_exceeded", "hard"]);
    const hardEve = await err(await grow("eve", "t2.typ", 500));
    expect(hardEve.message).toContain("is out of storage space");
    expect((await core.as("alice", "/api/account/usage").then((r) => r.json())).level).toBe("hard");
    // ... but it can shrink (freeing space is always possible), and the admin is never blocked
    expect((await grow("alice", "t1.typ", 100)).status).toBe(200);
    expect((await grow("admin", "admin-edit.typ", 5000)).status).toBe(200);
    // freeing the assets brings everything back
    expect((await core.as("alice", `/api/projects/${pid}/files/a.dat`, { method: "DELETE" })).status).toBe(200);
    expect((await core.as("alice", `/api/projects/${pid}/files/b.dat`, { method: "DELETE" })).status).toBe(200);
    expect((await put(core, "alice", pid, "new.dat", blob(5 * KB))).status).toBe(200);
    expect((await core.as("alice", "/api/projects", { json: { name: "again" } })).status).toBe(201);
    // every refusal is aggregated into one admin-visible audit entry
    core.auth.limits.flushHits();
    const hits = core.auth.audit.list({ kind: "limit_hits" });
    expect(hits).toHaveLength(1);
    expect((hits[0]!.detail!.hits as { kind: string; count: number }[]).find((h) => h.kind === "quota")!.count).toBeGreaterThanOrEqual(8);
  });

  test("MCP agents are held to the owner's quota too (text and asset writes)", async () => {
    const core = await setup();
    const pid = await owned(core, 20_000);
    await put(core, "alice", pid, "a.dat", blob(19 * KB));
    await core.store.writeText(pid, "x.typ", "y".repeat(2000), { name: "alice (agent)", icon: "robot", color: "#000000", kind: "agent", userId: core.ids.alice }); // takes it past 100 %: text still fine
    const l = core.auth.limits;
    expect(() => l.check({ kind: "asset", projectId: pid, bytes: 10 }, { name: "a", icon: "fox", color: "#000000", userId: core.ids.alice })).toThrow(/storage is full/);
    await expect(core.store.putAsset(pid, "z.dat", blob(10), undefined, { name: "x", icon: "fox", color: "#000000", userId: core.ids.eve })).rejects.toMatchObject({ code: "quota_exceeded" });
    // URL downloads are capped up front by what is left (nothing is left here), admins by the upload limit only
    expect(l.maxBytesFor(pid, { name: "a", icon: "fox", color: "#000000", userId: core.ids.alice })).toBe(0);
    expect(l.maxBytesFor(pid, { name: "a", icon: "fox", color: "#000000", userId: core.ids.admin })).toBe(100 * 1024 * 1024);
    // text still grows while below 110 % ... and is refused once above
    const eve = { name: "x", icon: "fox", color: "#000000", userId: core.ids.eve };
    await core.store.writeText(pid, "big.typ", "y".repeat(4000), eve);
    await expect(core.store.writeText(pid, "big2.typ", "y".repeat(100), eve)).rejects.toMatchObject({ code: "quota_exceeded", details: { level: "hard", isOwner: false } });
    // admins as actors and as owners are exempt
    await core.store.writeText(pid, "big2.typ", "y".repeat(4000), { name: "admin", icon: "fox", color: "#000000", userId: core.ids.admin });
    expect(core.auth.limits.check({ kind: "asset", projectId: pid, bytes: 10 }, { name: "x", icon: "fox", color: "#000000", userId: core.ids.admin })).toBeUndefined();
  });

  test("project size, projects per user, and per-user overrides (PATCH storageQuotaMb / maxProjects)", async () => {
    const core = await setup({ MAX_PROJECT_MB: "1", DEFAULT_USER_MAX_PROJECTS: "2" });
    const a = await owned(core, null, "p1");
    // 1 MiB project cap
    const big = await put(core, "alice", a, "big.dat", blob(1_100_000));
    expect([big.status, (await err(big)).code]).toEqual([413, "project_size_limit"]);
    expect((await put(core, "alice", a, "ok.dat", blob(900_000))).status).toBe(200);
    expect((await put(core, "alice", a, "more.dat", blob(200_000))).status).toBe(413);
    // 2 projects per user
    expect((await core.as("alice", "/api/projects", { json: { name: "p2" } })).status).toBe(201);
    const third = await core.as("alice", "/api/projects", { json: { name: "p3" } });
    const e = await err(third);
    expect([third.status, e.code, e.details!.maxProjects]).toEqual([413, "quota_exceeded", 2]);
    // an admin raises one user's limits (and audits it); null = back to the default
    const patch = await core.as("admin", `/api/admin/users/${core.ids.alice}`, { method: "PATCH", json: { maxProjects: 5, storageQuotaMb: 7 } });
    expect(await patch.json()).toMatchObject({ maxProjects: 5, storageQuotaMb: 7, storageQuotaBytes: 7 * 1024 * 1024, effectiveStorageBytes: 7 * 1024 * 1024, effectiveMaxProjects: 5 });
    expect((await core.as("alice", "/api/projects", { json: { name: "p3" } })).status).toBe(201);
    expect(core.auth.audit.list({ kind: "user_update" })[0]!.detail).toMatchObject({ storageQuotaMb: 7, maxProjects: 5, quotaOverride: { from: { storageQuotaMb: null, maxProjects: null } } });
    const reset = await core.as("admin", `/api/admin/users/${core.ids.alice}`, { method: "PATCH", json: { maxProjects: null, storageQuotaMb: null } });
    expect(await reset.json()).toMatchObject({ maxProjects: null, storageQuotaMb: null, effectiveMaxProjects: 2, effectiveStorageBytes: 1024 * 1024 * 1024 });
    // 0 = unlimited
    await core.as("admin", `/api/admin/users/${core.ids.alice}`, { method: "PATCH", json: { maxProjects: 0, storageQuotaMb: 0 } });
    const acc = await (await core.as("alice", "/api/account/usage")).json();
    expect([acc.limitBytes, acc.projects.max]).toEqual([null, null]);
    expect((await core.as("admin", `/api/admin/users/${core.ids.alice}`, { method: "PATCH", json: { storageQuotaMb: -1 } })).status).toBe(400);
  });

  test("instance defaults come from GET/PATCH /api/admin/settings and apply at once", async () => {
    const core = await setup();
    const s = await (await core.as("admin", "/api/admin/settings")).json();
    expect(s).toMatchObject({ defaultUserStorageMb: 1024, defaultUserMaxProjects: 0, maxProjectMb: 0, maxUploadMb: 100, maxFilesPerProject: 500, maxDocMb: 64, maxCompilesPerUser: 2, maxLspPerUser: 4, maxWsPerIp: 40 });
    const pid = await owned(core, null);
    const r = await core.as("admin", "/api/admin/settings", { method: "PATCH", json: { maxUploadMb: 1, maxFilesPerProject: 3, defaultUserMaxProjects: 1 } });
    expect(await r.json()).toMatchObject({ maxUploadMb: 1, maxFilesPerProject: 3, defaultUserMaxProjects: 1 });
    const tooBig = await put(core, "alice", pid, "big.dat", blob(1024 * 1024 + 1));
    expect([tooBig.status, (await err(tooBig)).code]).toEqual([413, "upload_too_large"]);
    expect((await put(core, "alice", pid, "ok.dat", blob(1000))).status).toBe(200);
    expect((await core.as("alice", "/api/projects", { json: { name: "second" } })).status).toBe(413); // 1 project
    expect(core.auth.audit.list({ kind: "settings_update" })[0]!.detail).toMatchObject({ maxUploadMb: { from: 100, to: 1 } });
    expect((await core.as("admin", "/api/admin/settings", { method: "PATCH", json: { maxUploadMb: -3 } })).status).toBe(400);
    expect((await core.as("alice", "/api/admin/settings", { method: "PATCH", json: { maxUploadMb: 5 } })).status).toBe(403);
  });
});

describe("files per project", () => {
  test("500 by default (text files + assets; folders do not count); grandfathered projects only stop growing; admins exempt", async () => {
    const core = await setup({ MAX_FILES_PER_PROJECT: "5" });
    const pid = await owned(core, null);
    for (const n of ["a", "b", "c", "d"]) expect((await core.as("alice", `/api/projects/${pid}/files/${n}.typ`, { method: "PUT", body: "x", headers: { "content-type": "text/plain" } })).status).toBe(200); // + main.typ = 5
    await core.as("alice", `/api/projects/${pid}/dirs`, { json: { path: "folder" } }); // folders are free
    const text = await core.as("alice", `/api/projects/${pid}/files/e.typ`, { method: "PUT", body: "x", headers: { "content-type": "text/plain" } });
    const e = await err(text);
    expect([text.status, e.code, e.details]).toEqual([413, "file_limit", { limit: 5, count: 5 }]);
    const asset = await put(core, "alice", pid, "f.dat", blob(10));
    expect([asset.status, (await err(asset)).code]).toEqual([413, "file_limit"]);
    expect((await core.as("alice", `/api/projects/${pid}/files/a.typ`, { method: "PUT", body: "changed", headers: { "content-type": "text/plain" } })).status).toBe(200); // existing files can change
    expect((await put(core, "admin", pid, "admin.dat", blob(10))).status).toBe(200);
    // already above the limit (grandfathered): nothing is deleted, adding is refused until it is below again
    expect((await core.as("alice", `/api/projects/${pid}/files/b.typ`, { method: "DELETE" })).status).toBe(200);
    expect((await core.as("alice", `/api/projects/${pid}/files/b2.typ`, { method: "PUT", body: "x", headers: { "content-type": "text/plain" } })).status).toBe(413); // admin's asset made it 6 -> 5 after the delete
    await core.as("alice", `/api/projects/${pid}/files/admin.dat`, { method: "DELETE" });
    expect((await core.as("alice", `/api/projects/${pid}/files/b2.typ`, { method: "PUT", body: "x", headers: { "content-type": "text/plain" } })).status).toBe(200);
    // import and clone count files too
    const files: Record<string, Uint8Array> = {};
    for (let i = 0; i < 6; i++) files[`f${i}.typ`] = strToU8("x");
    const imp = await core.as("alice", "/api/projects/import?name=big", { method: "POST", body: zipSync(files), headers: { "content-type": "application/zip" } });
    expect([imp.status, (await err(imp)).code]).toEqual([413, "file_limit"]);
    const clone = await core.as("alice", `/api/projects/${pid}/clone`, { json: {} });
    expect(clone.status).toBe(201); // 5 files fit
  });
});

describe("uploads: a lying or missing Content-Length cannot get past the limits", () => {
  const streamBody = (total: number, chunk = 50_000) => {
    let sent = 0;
    const s = new ReadableStream<Uint8Array>({ pull(c) { if (sent >= total) return c.close(); const n = Math.min(chunk, total - sent); sent += n; c.enqueue(new Uint8Array(n)); } });
    return { stream: s, sent: () => sent };
  };

  test("chunked body without Content-Length: stopped as soon as the budget is crossed", async () => {
    const core = await setup({ MAX_UPLOAD_MB: "1" });
    const pid = await owned(core, null);
    const { stream, sent } = streamBody(30 * 1024 * 1024);
    const res = await core.app.request(new Request(`http://localhost/api/projects/${pid}/assets/huge.dat`, {
      method: "PUT", body: stream, duplex: "half", headers: { cookie: core.cookieFor("alice"), origin: "http://localhost", "content-type": "application/octet-stream" },
    } as RequestInit));
    expect([res.status, (await err(res)).code]).toEqual([413, "upload_too_large"]);
    expect(sent()).toBeLessThan(5 * 1024 * 1024); // it did not read (or buffer) the 30 MB
    // the same against the owner's remaining storage
    const pid2 = await owned(core, 300_000, "small");
    const s2 = streamBody(2_000_000);
    const r2 = await core.app.request(new Request(`http://localhost/api/projects/${pid2}/assets/huge.dat`, {
      method: "PUT", body: s2.stream, duplex: "half", headers: { cookie: core.cookieFor("alice"), origin: "http://localhost", "content-type": "application/octet-stream" },
    } as RequestInit));
    expect([r2.status, (await err(r2)).code]).toEqual([413, "quota_exceeded"]);
    expect(s2.sent()).toBeLessThan(1_000_000);
  });

  test("a Content-Length over the budget is refused before a byte is read; a header SMALLER than the body is not believed either (multipart too)", async () => {
    const core = await setup({ MAX_UPLOAD_MB: "1" });
    const pid = await owned(core, null);
    const s = streamBody(10 * 1024 * 1024);
    const early = await core.app.request(new Request(`http://localhost/api/projects/${pid}/assets/h.dat`, {
      method: "PUT", body: s.stream, duplex: "half", headers: { cookie: core.cookieFor("alice"), origin: "http://localhost", "content-type": "application/octet-stream", "content-length": String(10 * 1024 * 1024) },
    } as RequestInit));
    expect([early.status, (await err(early)).code]).toEqual([413, "upload_too_large"]);
    expect(s.sent()).toBeLessThan(200_000); // only the prefetch of the stream; nothing was consumed
    // header says 100 bytes, the body has 3 MB (as a stream the declared length cannot be enforced by the HTTP layer here)
    const s2 = streamBody(3 * 1024 * 1024);
    const lie = await core.app.request(new Request(`http://localhost/api/projects/${pid}/assets/l.dat`, {
      method: "PUT", body: s2.stream, duplex: "half", headers: { cookie: core.cookieFor("alice"), origin: "http://localhost", "content-type": "application/octet-stream", "content-length": "100" },
    } as RequestInit));
    expect([lie.status, (await err(lie)).code]).toEqual([413, "upload_too_large"]);
    // multipart: the file part is measured, not the header
    const form = new FormData();
    form.set("file", new File([blob(1_500_000)], "big.dat"));
    const mp = await core.as("alice", `/api/projects/${pid}/assets/m.dat`, { method: "PUT", body: form });
    expect([mp.status, (await err(mp)).code]).toEqual([413, "upload_too_large"]);
    const ok = new FormData();
    ok.set("file", new File([blob(500_000)], "small.dat"));
    expect((await core.as("alice", `/api/projects/${pid}/assets/m2.dat`, { method: "PUT", body: ok })).status).toBe(200);
  });
});

describe("ZIP import hardening (real decompressed bytes, not declared sizes)", () => {
  test("zip bombs: ratio and total real size", () => {
    const bomb = zipSync({ "main.typ": strToU8("= x"), "data/zeros.dat": new Uint8Array(40 * 1024 * 1024) }, { level: 9 });
    expect(bomb.length).toBeLessThan(200_000);
    expect(() => parseZip(bomb)).toThrow(/decompression bomb/);
    // below the ratio rule the total budget stops it
    const big = zipSync({ "a.dat": blob(3_000_000), "b.dat": blob(3_000_000) });
    expect(() => parseZip(big, { maxTotalBytes: 5_000_000 })).toThrow(/too much data/);
    // a header that lies about the size is ignored: patch the declared sizes of the bomb to something tiny
    const lying = new Uint8Array(bomb);
    const dv = new DataView(lying.buffer);
    for (let i = 0; i + 30 < lying.length; i++) {
      if (dv.getUint32(i, true) === 0x04034b50) dv.setUint32(i + 22, 100, true); // local header: uncompressed size
      if (dv.getUint32(i, true) === 0x02014b50) dv.setUint32(i + 24, 100, true); // central directory: uncompressed size
    }
    expect(() => parseZip(lying, { maxTotalBytes: 5_000_000, maxRatio: 1e9 })).toThrow(/too much data/);
    expect(() => parseZip(lying)).toThrow(/bomb|invalid|too much/);
  });

  test("entry count, kept files, path rules, nesting, garbage", () => {
    const many: Record<string, Uint8Array> = {};
    for (let i = 0; i < 30; i++) many[`f${i}.typ`] = strToU8("x");
    expect(() => parseZip(zipSync(many), { maxEntries: 10 })).toThrow(/too many entries/);
    expect(() => parseZip(zipSync(many), { maxFiles: 10 })).toThrow(/too many files/);
    expect(Object.keys(parseZip(zipSync(many), { maxFiles: 30 }).files)).toHaveLength(30);
    const deep = zipSync({ [`${"d/".repeat(40)}x.typ`]: strToU8("x") });
    expect(() => parseZip(deep)).toThrow(/nested too deeply/);
    expect(() => parseZip(zipSync({ ["a".repeat(1100) + ".typ"]: strToU8("x") }))).toThrow(/too long/);
    const bad = parseZip(zipSync({ "../evil.typ": strToU8("x"), "/abs.typ": strToU8("x"), "ok.typ": strToU8("= ok"), "a\\b.typ": strToU8("x"), "__MACOSX/._x": strToU8("x") }));
    expect(Object.keys(bad.files).sort()).toEqual(["abs.typ", "ok.typ"]); // a leading slash is stripped; ".." / backslashes / junk are dropped
    expect(bad.skipped.length).toBeGreaterThanOrEqual(2);
    expect(() => parseZip(strToU8("PK-but-not-a-zip-at-all-----------"))).not.toThrow(); // no entries
    expect(() => parseZip(new Uint8Array([1, 2, 3]))).toThrow(/Not a valid ZIP/);
    // valid archives behave as before: wrapping folder stripped, text/assets split, directories kept
    const ok = parseZip(zipSync({ "proj/main.typ": strToU8("= a"), "proj/img/p.png": blob(20), "proj/sub/": new Uint8Array(0) }));
    expect(Object.keys(ok.files)).toEqual(["main.typ"]);
    expect(Object.keys(ok.assets)).toEqual(["img/p.png"]);
    expect(ok.fileCount).toBe(2);
    expect(ok.totalBytes).toBe(3 + 20);
  });

  test("REST: a bomb and an over-quota archive answer 413 and create nothing", async () => {
    const core = await setup();
    const before = (await core.store.listProjects()).length;
    const bomb = zipSync({ "main.typ": strToU8("= x"), "z.dat": new Uint8Array(30 * 1024 * 1024) }, { level: 9 });
    const r = await core.as("alice", "/api/projects/import?name=bomb", { method: "POST", body: bomb, headers: { "content-type": "application/zip" } });
    expect([r.status, (await err(r)).code]).toEqual([413, "payload_too_large"]);
    core.db.query("UPDATE users SET storage_quota_bytes = 50000 WHERE username = 'alice'").run();
    const big = zipSync({ "main.typ": strToU8("= x"), "a.dat": blob(40_000), "b.dat": blob(40_000) });
    const q = await core.as("alice", "/api/projects/import?name=big", { method: "POST", body: big, headers: { "content-type": "application/zip" } });
    expect([q.status, (await err(q)).code]).toEqual([413, "quota_exceeded"]);
    expect((await core.store.listProjects()).length).toBe(before);
    // multipart too
    const form = new FormData();
    form.set("file", new File([bomb], "bomb.zip"));
    const m = await core.as("alice", "/api/projects/import", { method: "POST", body: form });
    expect(m.status).toBe(413);
    expect((await core.store.listProjects()).length).toBe(before);
    // a valid archive within the quota still imports
    const fine = await core.as("alice", "/api/projects/import?name=fine", { method: "POST", body: zipSync({ "main.typ": strToU8("= fine") }), headers: { "content-type": "application/zip" } });
    expect(fine.status).toBe(201);
  });
});

describe("quota on the Yjs socket", () => {
  test("at 110 % edits that add content are dropped (reason quota-exceeded), deletions still apply", async () => {
    const core = await setup();
    const pid = await owned(core, 50_000);
    await put(core, "alice", pid, "a.dat", blob(49 * KB));
    await core.as("alice", `/api/projects/${pid}/files/t.typ`, { method: "PUT", body: "z".repeat(1000), headers: { "content-type": "text/plain" } });
    expect((await core.as("alice", "/api/account/usage").then((r) => r.json())).level).toBe("soft");
    const server = serve(core.app, 0);
    cleanups.push(() => server.stop(true));
    wsTuning.noticeEveryMs = 0;
    const open = (cookie: string) => {
      const headers = { cookie, origin: `http://localhost:${server.port}` };
      class S extends WebSocket { constructor(url: string | URL) { super(url, { headers } as never); } }
      const doc = new Y.Doc();
      const provider = new WebsocketProvider(`ws://localhost:${server.port}/ws/yjs`, pid, doc, { WebSocketPolyfill: S as never, disableBc: true });
      const denied: string[] = [];
      provider.messageHandlers[2] = (_e: unknown, dec: decoding.Decoder, p: WebsocketProvider) => { authProtocol.readAuthMessage(dec, p.doc, (_d: Y.Doc, reason: string) => denied.push(reason)); };
      cleanups.push(() => provider.destroy());
      return { doc, provider, denied, synced: new Promise<void>((r) => (provider.synced ? r() : provider.once("synced", () => r()))) };
    };
    const eve = open(core.cookieFor("eve")), admin = open(core.cookieFor("admin"));
    core.auth.access.setMember(pid, core.ids.eve!, "editor", null, Date.now());
    await Promise.all([eve.synced, admin.synced]);
    // soft (100-110 %): typing still works
    getFiles(eve.doc).get("t.typ")!.insert(0, "soft ok ");
    await until(async () => ((await core.store.readText(pid, "t.typ")) ?? "").startsWith("soft ok"));
    // push to hard through the REST path (text can grow until 110 %)
    await core.as("alice", `/api/projects/${pid}/files/more.typ`, { method: "PUT", body: "m".repeat(5500), headers: { "content-type": "text/plain" } });
    expect((await core.as("alice", "/api/account/usage").then((r) => r.json())).level).toBe("hard");
    await sleep(2100); // the websocket looks at a 2 s old view of the owner's usage
    const before = (await core.store.readText(pid, "t.typ"))!;
    getFiles(eve.doc).get("t.typ")!.insert(0, "HARD ");
    await until(() => eve.denied.includes("quota-exceeded"));
    await sleep(200);
    expect(await core.store.readText(pid, "t.typ")).toBe(before);
    // applied and reverted in one transaction: the sender's own copy loses the refused text too, other peers never see it
    await until(() => !getFiles(eve.doc).get("t.typ")!.toString().includes("HARD"));
    expect(getFiles(eve.doc).get("t.typ")!.toString()).toBe(before);
    expect(getFiles(admin.doc).get("t.typ")!.toString()).toBe(before);
    // attribution records are metadata: they are kept even in the refused window (otherwise text typed afterwards would be untinted)
    const serverDoc = core.store.docs.peek(pid)!.doc;
    eve.doc.transact(() => { getAuthors(eve.doc).set(String(eve.doc.clientID), { name: "Eve", icon: "fox", color: "#112233", id: "h:eve" }); getFiles(eve.doc).get("t.typ")!.insert(0, "REFUSED "); });
    await until(() => getAuthors(serverDoc).has(String(eve.doc.clientID)));
    await until(() => !getFiles(eve.doc).get("t.typ")!.toString().includes("REFUSED"));
    expect(await core.store.readText(pid, "t.typ")).toBe(before);
    expect(getAuthors(eve.doc).get(String(eve.doc.clientID))!.name).toBe("Eve");
    const pud = new Y.PermanentUserData(eve.doc);
    pud.setUserMapping(eve.doc, eve.doc.clientID, "Eve");
    await until(() => (serverDoc.getMap("users").size ?? 0) > 0);
    // a refused rename (a copy under a new name + removal of the old entry) must not lose the file
    eve.doc.transact(() => { const f = getFiles(eve.doc); const text = f.get("t.typ")!.toString(); f.delete("t.typ"); f.set("renamed.typ", new Y.Text(text)); });
    await until(() => getFiles(eve.doc).has("t.typ") && !getFiles(eve.doc).has("renamed.typ"));
    expect(await core.store.readText(pid, "t.typ")).toBe(before);
    expect(await core.store.readText(pid, "renamed.typ")).toBeNull();
    // deleting text is still allowed and takes effect
    getFiles(eve.doc).get("t.typ")!.delete(0, 8);
    await until(async () => !((await core.store.readText(pid, "t.typ")) ?? "").startsWith("soft ok"));
    // admins are never blocked
    getFiles(admin.doc).get("t.typ")!.insert(0, "ADMIN ");
    await until(async () => ((await core.store.readText(pid, "t.typ")) ?? "").startsWith("ADMIN"));
    // the clock gap is gone: once space is available again the SAME client's later edits sync (they used to queue as pending forever)
    expect((await core.as("alice", `/api/projects/${pid}/files/more.typ`, { method: "DELETE" })).status).toBe(200);
    expect((await core.as("alice", `/api/projects/${pid}/files/a.dat`, { method: "DELETE" })).status).toBe(200);
    await sleep(2100);
    getFiles(eve.doc).get("t.typ")!.insert(0, "LATER ");
    await until(async () => ((await core.store.readText(pid, "t.typ")) ?? "").startsWith("LATER "));
    expect(getFiles(admin.doc).get("t.typ")!.toString().startsWith("LATER ")).toBe(true);
  });
});

describe("rate limits and connection caps", () => {
  test("API burst limiter: X-RateLimit headers, 429 + Retry-After, per principal, window slides, health exempt", async () => {
    let now = 1_800_000_000_000;
    const core = await setup({ RATE_LIMIT_API_PER_MIN: "5" }, { now: () => now });
    const hit = (who: string | null) => core.as(who, "/api/session");
    const first = await hit("alice");
    expect([first.headers.get("x-ratelimit-limit"), first.headers.get("x-ratelimit-remaining")]).toEqual(["5", "4"]);
    for (let i = 0; i < 4; i++) expect((await hit("alice")).status).toBe(200);
    const limited = await hit("alice");
    expect(limited.status).toBe(429);
    expect((await err(limited)).code).toBe("rate_limited");
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(limited.headers.get("x-ratelimit-remaining")).toBe("0");
    expect((await hit("eve")).status).toBe(200); // per principal
    expect((await core.as(null, "/api/health")).status).toBe(200); // never limited
    expect((await core.as(null, "/api/health")).headers.get("x-ratelimit-limit")).toBeNull();
    // anonymous callers are limited per address
    for (let i = 0; i < 5; i++) await core.as(null, "/api/auth/config", { headers: { "x-forwarded-for": "198.51.100.9" } });
    expect((await core.as(null, "/api/auth/config", { headers: { "x-forwarded-for": "198.51.100.9" } })).status).toBe(429);
    expect((await core.as(null, "/api/auth/config", { headers: { "x-forwarded-for": "198.51.100.10" } })).status).toBe(200);
    now += 61_000;
    expect((await hit("alice")).status).toBe(200);
  });

  test("expensive routes have their own stricter bucket (RATE_LIMIT_HEAVY_PER_MIN)", async () => {
    const core = await setup({ RATE_LIMIT_HEAVY_PER_MIN: "2" });
    const pid = await owned(core, null);
    for (let i = 0; i < 2; i++) expect((await core.as("alice", `/api/projects/${pid}/export.zip`)).status).toBe(200);
    const r = await core.as("alice", `/api/projects/${pid}/export.zip`);
    expect([r.status, (await err(r)).code]).toEqual([429, "rate_limited_heavy"]);
    expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await core.as("alice", `/api/projects/${pid}/tree`)).status).toBe(200); // cheap routes unaffected
    expect((await core.as("eve", `/api/projects/${pid}/export.zip`)).status).toBe(404); // (no access) the bucket is per user
  });

  test("websocket connections per IP (MAX_WS_PER_IP); slots are released on close; other addresses unaffected", async () => {
    const core = await setup({ MAX_WS_PER_IP: "2" }, { modules: false });
    const pid = await owned(core, null);
    const server = serve(core.app, 0);
    cleanups.push(() => server.stop(true));
    const open = (ip: string) => {
      const ws = new WebSocket(`ws://localhost:${server.port}/ws/yjs/${pid}`, { headers: { cookie: core.cookieFor("alice"), origin: `http://localhost:${server.port}`, "x-forwarded-for": ip } } as never);
      const closed = new Promise<{ code: number; reason: string }>((r) => ws.addEventListener("close", (e) => r({ code: e.code, reason: e.reason })));
      const opened = new Promise<void>((r) => ws.addEventListener("open", () => r()));
      cleanups.push(() => ws.close());
      return { ws, closed, opened };
    };
    const a = open("203.0.113.1"), b = open("203.0.113.1");
    await Promise.all([a.opened, b.opened]);
    await sleep(100);
    const c = open("203.0.113.1");
    expect(await Promise.race([c.closed, sleep(5000).then(() => null)])).toEqual({ code: 4429, reason: "too_many_connections" });
    const other = open("203.0.113.2");
    await other.opened;
    expect(await Promise.race([other.closed, sleep(300).then(() => "open")])).toBe("open");
    a.ws.close();
    await a.closed;
    await sleep(300); // the server notices the close
    const d = open("203.0.113.1");
    await d.opened;
    expect(await Promise.race([d.closed, sleep(300).then(() => "open")])).toBe("open");
  });

  test("language servers per user (MAX_LSP_PER_USER) are capped; admins exempt", async () => {
    const core = await setup({ MAX_LSP_PER_USER: "1" }, { modules: false });
    // the caps are checked before a tinymist process is started: exercise the slot logic directly
    const l = core.auth.limits;
    const eve = l.userKey({ kind: "user", userId: core.ids.eve, isAdmin: false } as never);
    const r1 = l.acquire("lsp", eve);
    expect(r1).not.toBeNull();
    expect(l.acquire("lsp", eve)).toBeNull();
    expect(l.capError("lsp")).toMatchObject({ status: 429, code: "too_many_lsp", details: { retryAfterSec: 5, limit: 1 } });
    expect(l.acquire("lsp", l.userKey({ kind: "user", userId: core.ids.vic, isAdmin: false } as never))).not.toBeNull(); // per user
    expect(l.userKey({ kind: "user", userId: core.ids.admin, isAdmin: true } as never)).toBeUndefined(); // admins have no key: exempt
    expect(l.acquire("lsp", undefined)).not.toBeNull();
    r1!();
    expect(l.acquire("lsp", eve)).not.toBeNull();
    // end to end over the socket when tinymist is installed
    const { tinymistBinary } = await import("../src/compile/testing/config");
    if (!tinymistBinary()) return;
    const lsp = track(await makeAccounts({ modules: true, env: { MAX_LSP_PER_USER: "1", TINYMIST_BIN: tinymistBinary()! } }));
    await seedUsers(lsp);
    const f = await seedProject(lsp);
    const server = serve(lsp.app, 0);
    cleanups.push(() => server.stop(true));
    const open = (who: string) => {
      const ws = new WebSocket(`ws://localhost:${server.port}/ws/lsp/${f.pid}`, { headers: { cookie: lsp.cookieFor(who), origin: `http://localhost:${server.port}` } } as never);
      const closed = new Promise<{ code: number; reason: string }>((r) => ws.addEventListener("close", (e) => r({ code: e.code, reason: e.reason })));
      cleanups.push(() => ws.close());
      return { ws, closed };
    };
    const first = open("eve");
    await sleep(500);
    const second = open("eve");
    expect(await Promise.race([second.closed, sleep(8000).then(() => null)])).toEqual({ code: 4429, reason: "too_many_lsp" });
    expect(await Promise.race([first.closed, sleep(300).then(() => "open")])).toBe("open");
  });

  test("concurrent compiles per user (MAX_COMPILES_PER_USER): 429 + Retry-After; admins exempt; MCP compiles count; slots are released", async () => {
    const typst = typstBinary();
    if (!typst) return;
    const dir = join((await makeCore()).dir, "..", `slow-${crypto.randomUUID()}`);
    void dir;
    const core = track(await makeAccounts({ modules: true, env: { MAX_COMPILES_PER_USER: "1" } }));
    await seedUsers(core);
    const slow = join(core.dir, "slow-typst.sh");
    writeFileSync(slow, `#!/bin/sh\nsleep 1.5\nexec "${typst}" "$@"\n`);
    chmodSync(slow, 0o755);
    core.config.typstBin = slow; // the compile service reads it per run
    const f = await seedProject(core);
    const compile = (who: string) => core.as(who, `/api/projects/${f.pid}/compile`, { json: { format: "pdf" } });
    const [a, b] = await Promise.all([compile("eve"), (async () => { await sleep(300); return compile("eve"); })()]);
    expect([a.status, b.status]).toEqual([200, 429]);
    const e = await err(b);
    expect([e.code, Number(b.headers.get("retry-after"))]).toEqual(["too_many_compiles", 2]);
    // another user and the admin are not affected; the slot is free again afterwards
    const [c, d, x] = await Promise.all([compile("alice"), (async () => { await sleep(300); return compile("admin"); })(), (async () => { await sleep(300); return compile("admin"); })()]);
    expect([c.status, d.status, x.status]).toEqual([200, 200, 200]);
    expect((await compile("eve")).status).toBe(200);
    // MCP compile tools go through the same cap
    const { scopedCompile } = await import("../src/auth/scoped");
    const pr = core.auth.principalOf(new Request("http://localhost/", { headers: { cookie: core.cookieFor("vic") } }));
    const gate = Promise.withResolvers<void>();
    const fake = { compile: async () => { await gate.promise; return { result: { ok: true, diagnostics: [] }, files: [] }; }, check: async () => ({ ok: true, diagnostics: [] }), exportCapabilities: async () => ({}), documentIndex: async () => ({}) } as never;
    const sc = scopedCompile(core.auth, pr, fake);
    const p1 = sc.compile(f.pid, { format: "pdf" });
    await expect(sc.check(f.pid)).rejects.toMatchObject({ code: "too_many_compiles", status: 429 });
    gate.resolve();
    await p1;
    await expect(sc.check(f.pid)).resolves.toBeTruthy();
  }, 60_000);
});

describe("SSRF: the URL fetch used by MCP upload_asset", () => {
  const lan = Object.values(networkInterfaces()).flat().find((i) => i && i.family === "IPv4" && !i.internal)?.address;
  const serveLan = (handler: (req: Request) => Response | Promise<Response>) => { const s = Bun.serve({ hostname: "0.0.0.0", port: 0, fetch: handler }); cleanups.push(() => s.stop(true)); return s; };

  test("every private / loopback / link-local / metadata form is refused, also embedded in IPv6; public addresses pass", async () => {
    const blocked = ["127.0.0.1", "127.9.9.9", "0.0.0.0", "169.254.169.254", "224.0.0.1", "255.255.255.255", "::1", "::", "fe80::1", "febf::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::127.0.0.1", "64:ff9b::7f00:1", "64:ff9b::a9fe:a9fe", "2002:7f00:0001::", "2002:a9fe:a9fe::1", "0:0:0:0:0:0:0:1", "0000:0000:0000:0000:0000:ffff:7f00:0001", "not-an-ip"];
    for (const ip of blocked) expect(ipBlocked(ip, true), ip).toBe(true);
    const lanOnly = ["10.0.0.1", "10.255.255.255", "172.16.0.1", "172.31.255.255", "192.168.0.1", "100.64.0.1", "100.127.255.255", "198.18.0.1", "fc00::1", "fd12:3456::1", "::ffff:10.0.0.1", "::ffff:c0a8:101", "64:ff9b::a00:1", "2002:c0a8:101::"];
    for (const ip of lanOnly) { expect(ipBlocked(ip, false), `${ip} (strict)`).toBe(true); expect(ipBlocked(ip, true), `${ip} (lan allowed)`).toBe(false); }
    for (const ip of ["93.184.216.34", "8.8.8.8", "172.32.0.1", "100.128.0.1", "192.169.0.1", "2606:4700::1111", "2001:db8::1", "::ffff:8.8.8.8", "64:ff9b::808:808"]) expect(ipBlocked(ip, false), ip).toBe(false);
  });

  test("DNS is resolved ONCE and the connection goes to the validated address with the original Host (rebinding closed)", async () => {
    if (!lan) return;
    const seen: string[] = [];
    const server = serveLan((req) => { seen.push(req.headers.get("host") ?? ""); return new Response("payload", { headers: { "content-type": "text/plain" } }); });
    let calls = 0;
    // a rebinding attacker: the first answer is acceptable, every later one points at loopback
    const resolve = async () => (++calls === 1 ? [{ address: lan, family: 4 }] : [{ address: "127.0.0.1", family: 4 }]);
    const r = await downloadUrl(`http://rebind.test:${server.port}/x`, 1000, { allowPrivate: true, resolve });
    expect(Buffer.from(r.data).toString()).toBe("payload");
    expect(calls).toBe(1);
    expect(seen).toEqual([`rebind.test:${server.port}`]); // Host preserved: virtual hosts keep working
    // the system resolver is never asked (this name does not exist): had it re-resolved, the request would have failed
  });

  test("a hostname with ANY private answer is refused; redirects are re-validated hop by hop", async () => {
    if (!lan) return;
    const hits: string[] = [];
    const server = serveLan((req) => {
      const u = new URL(req.url);
      hits.push(u.pathname);
      if (u.pathname === "/to-loopback") return new Response(null, { status: 302, headers: { location: `http://evil.test:${server.port}/secret` } });
      if (u.pathname === "/ok-redirect") return new Response(null, { status: 302, headers: { location: `http://good.test:${server.port}/final` } });
      if (u.pathname === "/loop") return new Response(null, { status: 302, headers: { location: `/loop` } });
      if (u.pathname === "/final") return new Response("final");
      return new Response("secret");
    });
    const dns: Record<string, string[]> = { "a.test": [lan], "good.test": [lan], "evil.test": ["127.0.0.1"], "mixed.test": [lan, "169.254.169.254"], "v6.test": ["::ffff:7f00:1"] };
    const resolve = async (h: string) => (dns[h] ?? []).map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
    const base = `:${server.port}`;
    await expect(downloadUrl(`http://mixed.test${base}/x`, 100, { allowPrivate: true, resolve })).rejects.toThrow(/Refusing/); // one bad record spoils it
    await expect(downloadUrl(`http://v6.test${base}/x`, 100, { allowPrivate: true, resolve })).rejects.toThrow(/Refusing/);
    await expect(downloadUrl(`http://nowhere.test${base}/x`, 100, { allowPrivate: true, resolve })).rejects.toThrow(/Cannot resolve/);
    await expect(downloadUrl(`http://a.test${base}/to-loopback`, 100, { allowPrivate: true, resolve })).rejects.toThrow(/Refusing/); // redirect to a name that resolves to loopback
    expect(hits).toEqual(["/to-loopback"]); // the second hop was never contacted
    expect(Buffer.from((await downloadUrl(`http://a.test${base}/ok-redirect`, 100, { allowPrivate: true, resolve })).data).toString()).toBe("final");
    await expect(downloadUrl(`http://a.test${base}/loop`, 100, { allowPrivate: true, resolve })).rejects.toThrow(/Too many redirects/);
    // redirect to an IP literal / non-http scheme
    const lit = serveLan(() => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data" } }));
    await expect(downloadUrl(`http://a.test:${lit.port}/`, 100, { allowPrivate: true, resolve })).rejects.toThrow(/Refusing/);
    const ftp = serveLan(() => new Response(null, { status: 302, headers: { location: "ftp://a.test/x" } }));
    await expect(downloadUrl(`http://a.test:${ftp.port}/`, 100, { allowPrivate: true, resolve })).rejects.toThrow(/Only http/);
    // private ranges are refused unless allowed (accounts default)
    if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(lan)) {
      await expect(downloadUrl(`http://a.test${base}/final`, 100, { allowPrivate: false, resolve })).rejects.toThrow(/private-network/);
    }
  });

  test("size and time caps", async () => {
    if (!lan) return;
    const big = serveLan(() => new Response(new ReadableStream({ async pull(c) { await sleep(1); c.enqueue(new Uint8Array(100_000)); } })));
    const resolve = async () => [{ address: lan, family: 4 }];
    await expect(downloadUrl(`http://big.test:${big.port}/`, 1_000_000, { allowPrivate: true, resolve })).rejects.toThrow(/exceeds|limit/);
    const declared = serveLan(() => new Response(new Uint8Array(5000)));
    await expect(downloadUrl(`http://d.test:${declared.port}/`, 1000, { allowPrivate: true, resolve })).rejects.toThrow(/5000 bytes|exceeds/);
    const slow = serveLan(async () => { await sleep(3000); return new Response("late"); });
    await expect(downloadUrl(`http://s.test:${slow.port}/`, 1000, { allowPrivate: true, resolve, timeoutMs: 400 })).rejects.toThrow(/timed out/);
    const notFound = serveLan(() => new Response("no", { status: 404 }));
    await expect(downloadUrl(`http://n.test:${notFound.port}/`, 1000, { allowPrivate: true, resolve })).rejects.toThrow(/HTTP 404/);
  });
});

describe("audit log API", () => {
  test("admin only; filters, paging, actor names; IPs follow SHOW_IPS; pruned after 90 days", async () => {
    let now = 1_800_000_000_000;
    const core = await setup({}, { now: () => now });
    await core.as("admin", `/api/admin/users/${core.ids.vic}`, { method: "PATCH", json: { storageQuotaMb: 3 }, headers: { "x-forwarded-for": "203.0.113.5" } });
    await core.as("admin", "/api/admin/settings", { method: "PATCH", json: { guestExport: false } });
    await core.as("alice", "/api/projects", { json: { name: "t" } });
    const q = async (qs = "", who = "admin") => core.as(who, `/api/admin/audit${qs}`);
    expect((await q("", "alice")).status).toBe(403);
    expect((await core.as(null, "/api/admin/audit")).status).toBe(401);
    const all = await (await q()).json();
    expect(all.entries.length).toBeGreaterThanOrEqual(3);
    const ids = all.entries.map((e: { id: number }) => e.id);
    expect(ids).toEqual([...ids].sort((a, b) => b - a)); // newest first
    const upd = all.entries.find((e: { kind: string }) => e.kind === "user_update");
    expect(upd).toMatchObject({ actor: { username: "admin", displayName: "admin" }, actorIp: "203.0.113.5", target: "vic", detail: { storageQuotaMb: 3 } });
    // filters
    const byKind = await (await q("?kind=settings_update")).json();
    expect(byKind.entries.map((e: { kind: string }) => e.kind)).toEqual(["settings_update"]);
    expect((await (await q(`?actor=${core.ids.admin}`)).json()).entries.every((e: { actor: { username: string } | null }) => e.actor?.username === "admin")).toBe(true);
    expect((await (await q("?actor=admin&kind=user_update")).json()).entries).toHaveLength(1);
    expect((await (await q("?actor=nobody")).json()).entries).toEqual([]);
    // paging
    const page1 = await (await q("?limit=2")).json();
    expect(page1.entries).toHaveLength(2);
    expect(page1.nextBefore).toBe(page1.entries[1].id);
    const page2 = await (await q(`?limit=2&before=${page1.nextBefore}`)).json();
    expect(page2.entries.length).toBeGreaterThanOrEqual(1);
    expect(page2.entries[0].id).toBeLessThan(page1.entries[1].id);
    expect((await (await q(`?limit=100&before=${all.entries.at(-1).id}`)).json()).nextBefore).toBeNull(); // the end
    expect((await q("?limit=abc")).status).toBe(400);
    expect((await (await q("?limit=100000")).json()).entries.length).toBeLessThanOrEqual(500);
    // retention: 90 days
    core.auth.audit.log({ kind: "ancient" });
    core.db.query("UPDATE audit_log SET at = ? WHERE kind = 'ancient'").run(now - 91 * 86_400_000);
    core.auth.audit.log({ kind: "recent" });
    core.db.query("UPDATE audit_log SET at = ? WHERE kind = 'recent'").run(now - 89 * 86_400_000);
    core.auth.audit.prune();
    expect((await (await q("?kind=ancient")).json()).entries).toEqual([]);
    expect((await (await q("?kind=recent")).json()).entries).toHaveLength(1);
    // SHOW_IPS=none hides the addresses from the audit view as well
    const quiet = await setup({ SHOW_IPS: "none" });
    await quiet.as("admin", `/api/admin/users/${quiet.ids.vic}`, { method: "PATCH", json: { maxProjects: 3 }, headers: { "x-forwarded-for": "203.0.113.5" } });
    const e = (await (await quiet.as("admin", "/api/admin/audit?kind=user_update")).json()).entries[0];
    expect(e.actorIp).toBeNull();
  });

  test("the events the admin area needs are all recorded", async () => {
    const core = await setup({ REGISTRATION: "invite" });
    const pid = await owned(core, null);
    const J = { "content-type": "application/json" };
    void J;
    await core.as("admin", `/api/admin/users/${core.ids.vic}`, { method: "PATCH", json: { storageQuotaMb: 5 } }); // quota override
    await core.as("admin", "/api/admin/settings", { method: "PATCH", json: { maxUploadMb: 10 } }); // settings
    await core.as("alice", `/api/projects/${pid}/transfer`, { json: { username: "eve" } }); // ownership transfer
    await core.as("eve", `/api/projects/${pid}/shares`, { json: { role: "viewer" } }); // share creation
    await core.as("admin", "/api/admin/invites", { json: {} }); // invite creation
    await core.as("admin", `/api/admin/users/${core.ids.oscar}/sessions`, { method: "DELETE" }); // session revocation
    await core.as("admin", `/api/admin/users/${core.ids.dan}`, { method: "PATCH", json: { disabled: true } });
    await core.as("admin", "/api/admin/users", { json: { username: "newbie" } });
    await core.as("admin", `/api/admin/users/${core.ids.dan}`, { method: "DELETE" });
    const kinds = new Set((await (await core.as("admin", "/api/admin/audit?limit=500")).json()).entries.map((e: { kind: string }) => e.kind));
    for (const k of ["user_update", "settings_update", "project_transfer", "share_create", "invite_create", "session_revoke_admin", "user_create", "user_delete"]) expect(kinds.has(k), k).toBe(true);
    void PASSWORD;
  });
});

describe("none mode: nothing is enforced, the new endpoints are absent", () => {
  test("big uploads and many files pass; /api/account/usage etc. answer 404 auth_disabled; no rate limit headers", async () => {
    const core = track(await makeCore({ env: { DEFAULT_USER_STORAGE_MB: "1", MAX_FILES_PER_PROJECT: "2", RATE_LIMIT_API_PER_MIN: "1" } }));
    expect(core.config.auth.mode).toBe("none");
    const p = await core.store.createProject({ name: "p" });
    const up = async (name: string, n: number) => core.app.request(`/api/projects/${p.id}/assets/${name}`, { method: "PUT", body: new Uint8Array(n), headers: { "content-type": "application/octet-stream" } });
    expect((await up("a.dat", 3 * 1024 * 1024)).status).toBe(200); // over the 1 MB "default"
    for (let i = 0; i < 4; i++) expect((await up(`f${i}.dat`, 10)).status).toBe(200); // over the 2-file "limit"
    for (let i = 0; i < 5; i++) { const r = await core.app.request("/api/session"); expect(r.status).toBe(200); expect(r.headers.get("x-ratelimit-limit")).toBeNull(); }
    for (const path of ["/api/account/usage", `/api/projects/${p.id}/usage`, "/api/admin/projects", "/api/admin/audit"]) {
      const r = await core.app.request(path);
      expect([path, r.status, (await r.json()).error.code]).toEqual([path, 404, "auth_disabled"]);
    }
    // the pre-existing sanity caps still hold
    const big = await up("huge.dat", 101 * 1024 * 1024);
    expect(big.status).toBe(413);
    expect(core.store.usage).toBeDefined();
    expect(existsSync(core.dir)).toBe(true);
  });
});
