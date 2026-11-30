import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { makeAccounts, seedProject, seedUsers, type AccountsCore } from "./auth-helpers";
import { makeCore } from "./helpers";

setDefaultTimeout(30_000);
const cleanups: (() => void)[] = [];
afterEach(() => { for (const c of cleanups.splice(0).reverse()) { try { c(); } catch { /* gone */ } } });
const setup = async (o: Parameters<typeof makeAccounts>[0] = {}) => {
  const core = await makeAccounts({ modules: false, ...o });
  cleanups.push(() => core.cleanup());
  await seedUsers(core);
  return core;
};
const blob = (n: number) => crypto.getRandomValues(new Uint8Array(n));
const json = async <T = any>(r: Response) => (await r.json()) as T;
const MIB = 1024 * 1024;

async function ownedProject(core: AccountsCore, name = "p") {
  return (await json<{ id: string }>(await core.as("alice", "/api/projects", { json: { name } }))).id;
}

describe("quotaLevel on /access", () => {
  test("ok < 80 % <= warn < 100 % <= full < 110 % <= over; numbers only for the owner and admins; none mode and unlimited owners get none", async () => {
    const core = await setup();
    const pid = await ownedProject(core);
    core.auth.access.setMember(pid, core.ids.eve!, "editor", null, Date.now());
    core.db.query("UPDATE users SET storage_quota_bytes = ? WHERE username = 'alice'").run(1000 * 1000);
    const level = async (who: string) => (await json(await core.as(who, `/api/projects/${pid}/access`))).quotaLevel;
    const fill = async (bytes: number) => { // set the usage row directly: the accounting itself is covered elsewhere
      core.db.query("INSERT INTO project_usage (project_id, asset_bytes, text_bytes, version_bytes, updated_at) VALUES (?, ?, 0, 0, 0) ON CONFLICT(project_id) DO UPDATE SET asset_bytes = excluded.asset_bytes").run(pid, bytes);
    };
    for (const [bytes, want] of [[100_000, "ok"], [790_000, "ok"], [810_000, "warn"], [990_000, "warn"], [1_010_000, "full"], [1_090_000, "full"], [1_110_000, "over"]] as const) {
      await fill(bytes);
      const owner = await level("alice");
      expect(owner).toMatchObject({ level: want, ownerName: "alice", limitBytes: 1_000_000 });
      expect(owner.usedBytes).toBeGreaterThanOrEqual(bytes); // (+ the project's own text)
      expect(owner.usedBytes).toBeLessThan(bytes + 5000);
      expect(Object.keys(await level("admin")).sort()).toEqual(["level", "limitBytes", "ownerName", "usedBytes"]);
      expect(await level("eve")).toEqual({ level: want, ownerName: "alice" }); // collaborators: the level, no numbers
    }
    core.db.query("UPDATE users SET storage_quota_bytes = 0 WHERE username = 'alice'").run();
    expect((await json(await core.as("alice", `/api/projects/${pid}/access`))).quotaLevel).toBeUndefined(); // unlimited
    const none = await makeCore({ env: { AUTH_MODE: "none" } });
    cleanups.push(() => none.cleanup());
    const p = await none.store.createProject({ name: "n" });
    expect(await json(await none.app.request(`/api/projects/${p.id}/access`))).toEqual({ role: "owner", canEdit: true, canComment: true, canManage: true, canDelete: true, canTransfer: true, canClone: true });
  });
});

describe("deleting versions frees space", () => {
  const age = (core: AccountsCore, vid: string, ms: number) => core.db.query("UPDATE versions SET created_at = created_at - ? WHERE id = ?").run(ms, vid);
  const usage = async (core: AccountsCore, pid: string) => json(await core.as("alice", `/api/projects/${pid}/usage`));

  test("a deleted big asset only frees quota once the versions that still hold it are deleted; its blob is removed at once", async () => {
    const core = await setup();
    const pid = await ownedProject(core);
    const big = blob(3 * MIB);
    await core.store.putAsset(pid, "big.bin", big, undefined, { name: "Alice", icon: "fox", color: "#123456", userId: core.ids.alice });
    const v1 = await core.store.createVersion(pid, { label: "with big", kind: "manual" });
    await core.store.remove(pid, "big.bin");
    core.store.usage.recompute(pid);
    let u = await usage(core, pid);
    expect(u.assetBytes).toBe(0);
    expect(u.versions.onlyInVersions).toEqual({ blobs: 1, bytes: 3 * MIB }); // the breakdown shows why the space is still used
    expect(u.versionBytes).toBe(u.versions.snapshotBytes + 3 * MIB);
    const before = (await json(await core.as("alice", "/api/account/usage"))).usedBytes;
    const blobsBefore = core.blobs.objects.size;
    // too young: refused
    const young = await core.as("alice", `/api/projects/${pid}/versions/${v1.id}`, { method: "DELETE" });
    expect([young.status, (await json(young)).error.code]).toEqual([409, "conflict"]);
    age(core, v1.id, 5 * 60_000);
    const del = await core.as("alice", `/api/projects/${pid}/versions/${v1.id}`, { method: "DELETE" });
    expect(del.status).toBe(200);
    expect(await json(del)).toMatchObject({ ok: true, blobsRemoved: 1 });
    expect(core.blobs.objects.size).toBe(blobsBefore - 1); // not after the hourly grace period
    u = await usage(core, pid);
    expect(u.versions.onlyInVersions).toEqual({ blobs: 0, bytes: 0 });
    expect((await json(await core.as("alice", "/api/account/usage"))).usedBytes).toBeLessThan(before - 3 * MIB + 10_000); // the owner's quota dropped
    expect((await core.as("alice", `/api/projects/${pid}/versions/${v1.id}`, { method: "DELETE" })).status).toBe(404);
    expect(core.auth.audit.list({ kind: "version_delete" })[0]).toMatchObject({ target: pid, detail: { versionId: v1.id, blobsRemoved: 1 } });
  });

  test("blobs still used by the live project or another version are kept", async () => {
    const core = await setup();
    const pid = await ownedProject(core);
    await core.store.putAsset(pid, "keep.bin", blob(1000));
    const a = await core.store.createVersion(pid, { kind: "manual", label: "a" });
    const b = await core.store.createVersion(pid, { kind: "manual", label: "b" });
    age(core, a.id, 120_000); age(core, b.id, 120_000);
    const r = await json(await core.as("alice", `/api/projects/${pid}/versions/${a.id}`, { method: "DELETE" }));
    expect(r.blobsRemoved).toBe(0);
    expect(await core.store.getAssetBytes(pid, "keep.bin")).not.toBeNull();
    expect((await core.store.getVersion(pid, b.id))!.assets["keep.bin"]).toBeTruthy();
  });

  test("agent baselines of the last 7 days are protected; older ones can go; only owners and admins may delete", async () => {
    const core = await setup();
    const f = await seedProject(core);
    const base = await core.store.createVersion(f.pid, { kind: "agent", label: "agent baseline" });
    age(core, base.id, 3 * 86_400_000);
    const protectedRes = await core.as("alice", `/api/projects/${f.pid}/versions/${base.id}`, { method: "DELETE" });
    expect([protectedRes.status, (await json(protectedRes)).error.message]).toEqual([409, expect.stringContaining("agent session")]);
    age(core, base.id, 5 * 86_400_000);
    for (const who of ["eve", "carl", "vic"]) expect([who, [403, 404].includes((await core.as(who, `/api/projects/${f.pid}/versions/${base.id}`, { method: "DELETE" })).status)]).toEqual([who, true]);
    expect((await core.as("admin", `/api/projects/${f.pid}/versions/${base.id}`, { method: "DELETE" })).status).toBe(200);
  });

  test("prune: keepLast + olderThanDays, protected versions skipped, dryRun reports without deleting", async () => {
    const core = await setup();
    const pid = await ownedProject(core);
    await core.store.putAsset(pid, "x.bin", blob(500_000));
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) { const v = await core.store.createVersion(pid, { kind: "manual", label: `v${i}` }); ids.push(v.id); await Bun.sleep(2); }
    const agent = await core.store.createVersion(pid, { kind: "agent", label: "recent agent" });
    // ages: v0 10 d, v1 9 d, v2 8 d, v3 2 d, v4 1 d, v5 5 min; the agent baseline 1 d (protected)
    [10, 9, 8, 2, 1].forEach((d, i) => age(core, ids[i]!, d * 86_400_000));
    age(core, ids[5]!, 5 * 60_000); age(core, agent.id, 86_400_000);
    const prune = (body: Record<string, unknown>) => core.as("alice", `/api/projects/${pid}/versions/prune`, { json: body });
    const dry = await json(await prune({ keepLast: 2, olderThanDays: 7, dryRun: true }));
    expect(dry).toMatchObject({ removed: 3, dryRun: true, freedBytes: 0 }); // v0..v2: older than 7 d and not among the newest two
    expect((await core.store.listVersions(pid)).length).toBe(7);
    const real = await json(await prune({ keepLast: 2, olderThanDays: 7 }));
    expect(real).toMatchObject({ removed: 3, kept: 4, dryRun: false });
    expect((await core.store.listVersions(pid)).map((v) => v.id).sort()).toEqual([ids[3]!, ids[4]!, ids[5]!, agent.id].sort());
    const all = await json(await prune({ keepLast: 0, olderThanDays: 0 }));
    expect(all.skipped).toBe(1); // the agent baseline (only those and versions younger than a minute are protected)
    expect((await core.store.listVersions(pid)).map((v) => v.id)).toEqual([agent.id]);
    expect((await prune({ keepLast: -1, olderThanDays: 1 })).status).toBe(400);
    expect((await core.as("eve", `/api/projects/${pid}/versions/prune`, { json: { keepLast: 0, olderThanDays: 0 } })).status).toBe(404);
  });
});

describe("audit API and admin settings", () => {
  test("since/until, projectName / targetUser resolved at read time (null once deleted), target kinds", async () => {
    let now = 1_800_000_000_000;
    const core = await setup({ now: () => now });
    const f = await seedProject(core, "Named project");
    now += 1000;
    core.auth.audit.log({ kind: "share_create", actorUserId: core.ids.alice, target: f.pid, detail: { role: "viewer" } });
    now += 1000;
    const marker = now;
    core.auth.audit.log({ kind: "user_update", actorUserId: core.ids.admin, target: "eve", detail: {} });
    core.auth.audit.log({ kind: "project_clone", actorUserId: core.ids.alice, target: f.pid, detail: { to: f.pid } });
    now += 1000;
    core.auth.audit.log({ kind: "user_delete", actorUserId: core.ids.admin, target: "gone-user", detail: {} });
    const audit = async (qs: string) => (await json(await core.as("admin", `/api/admin/audit?${qs}`))).entries as any[];
    const all = await audit("limit=50");
    const share = all.find((e) => e.kind === "share_create");
    expect(share).toMatchObject({ targetKind: "project", projectName: "Named project", targetUser: null });
    expect(all.find((e) => e.kind === "user_update")).toMatchObject({ targetKind: "user", targetUser: { username: "eve", displayName: expect.any(String), id: core.ids.eve }, projectName: null });
    expect(all.find((e) => e.kind === "project_clone").detailProjects).toEqual({ [f.pid]: "Named project" });
    expect(all.find((e) => e.kind === "user_delete")).toMatchObject({ targetKind: "user", targetUser: null }); // no such account (any more)
    // time window: since inclusive, until exclusive
    expect((await audit(`since=${marker}&limit=50`)).map((e) => e.kind).sort()).toEqual(["project_clone", "user_delete", "user_update"]);
    expect((await audit(`since=${marker}&until=${marker + 1000}&limit=50`)).map((e) => e.kind).sort()).toEqual(["project_clone", "user_update"]);
    expect(await audit(`until=${marker - 5000}&kind=share_create`)).toEqual([]);
    expect((await core.as("admin", "/api/admin/audit?since=x")).status).toBe(400);
    // deleted project: the id stays, the name is null
    await core.store.deleteProject(f.pid);
    expect((await audit("kind=share_create")).at(0)).toMatchObject({ target: f.pid, projectName: null });
  });

  test("GET/PATCH /api/admin/settings carry the environment defaults and which keys are custom", async () => {
    const core = await setup({ env: { MAX_UPLOAD_MB: "50", REGISTRATION: "invite" } });
    const get = async () => json(await core.as("admin", "/api/admin/settings"));
    let s = await get();
    expect(s).toMatchObject({ maxUploadMb: 50, registration: "invite", overridden: [], defaults: { maxUploadMb: 50, registration: "invite", defaultUserStorageMb: 1024, guestExport: true } });
    const patched = await json(await core.as("admin", "/api/admin/settings", { method: "PATCH", json: { maxUploadMb: 20, guestExport: false } }));
    expect(patched).toMatchObject({ maxUploadMb: 20, guestExport: false, defaults: { maxUploadMb: 50, guestExport: true } });
    expect(patched.overridden.sort()).toEqual(["guestExport", "maxUploadMb"]);
    s = await get();
    expect(s.overridden.sort()).toEqual(["guestExport", "maxUploadMb"]);
    await core.as("admin", "/api/admin/settings", { method: "PATCH", json: { maxUploadMb: 50 } }); // back to the default value: no longer custom
    expect((await get()).overridden).toEqual(["guestExport"]);
  });

  test("GET /api/admin/tokens names the owner and the project", async () => {
    const core = await setup();
    const f = await seedProject(core, "Tok project");
    await core.as("eve", "/api/account/tokens", { json: { label: "bot", scope: "read", projectId: f.pid } });
    const list = await json<any[]>(await core.as("admin", "/api/admin/tokens"));
    expect(list.find((t) => t.label === "bot")).toMatchObject({ userId: core.ids.eve, username: "eve", displayName: expect.any(String), projectId: f.pid, projectName: "Tok project" });
  });
});
