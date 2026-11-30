import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import * as authProtocol from "y-protocols/auth";
import * as decoding from "lib0/decoding";
import { getFiles, roleAtLeast, PROJECT_ROLE_RANK } from "@typst-collab/shared";
import { migrate } from "../src/core/db";
import { serve } from "../src/core/app";
import { wsTuning } from "../src/auth/ws";
import { makeAccounts, makeGuest, PASSWORD, seedProject, seedUsers, type AccountsCore } from "./auth-helpers";
import { sleep, until } from "./helpers";

setDefaultTimeout(60_000);
const cleanups: (() => void)[] = [];
afterEach(() => { for (const c of cleanups.splice(0).reverse()) { try { c(); } catch { /* gone */ } } wsTuning.noticeEveryMs = 5000; });
const json = async <T = any>(r: Response) => (await r.json()) as T;
let ipN = 0;
const freshIp = () => ({ "x-forwarded-for": `10.88.${Math.floor(ipN / 250)}.${ipN++ % 250}` });

async function setup(env: Record<string, string> = {}) {
  const core = await makeAccounts({ modules: true, env: { REGISTRATION: "invite", USERS_CAN_INVITE: "true", ...env } });
  cleanups.push(() => core.cleanup());
  await seedUsers(core);
  const f = await seedProject(core); // alice owns; mona manager, eve editor, carl commenter, vic viewer, dan editor
  return { core, f };
}
const members = (core: AccountsCore, who: string, pid: string) => core.as(who, `/api/projects/${pid}/members`);
const put = (core: AccountsCore, who: string, pid: string, body: Record<string, unknown>) => core.as(who, `/api/projects/${pid}/members`, { method: "PUT", json: body });
const age = (core: AccountsCore, vid: string, ms: number) => core.db.query("UPDATE versions SET created_at = created_at - ? WHERE id = ?").run(ms, vid);

describe("role ordering (shared helpers)", () => {
  test("viewer < commenter < editor < manager < owner", () => {
    expect(Object.entries(PROJECT_ROLE_RANK).sort((a, b) => a[1] - b[1]).map(([r]) => r)).toEqual(["viewer", "commenter", "editor", "manager", "owner"]);
    expect(roleAtLeast("manager", "editor")).toBe(true);
    expect(roleAtLeast("editor", "manager")).toBe(false);
    expect(roleAtLeast(null, "viewer")).toBe(false);
  });
});

describe("migration 8", () => {
  test("project_members accepts `manager`, keeps every existing row and column, keeps the index; share links still refuse it", () => {
    const db = new Database(":memory:");
    migrate(db, 7);
    db.run("INSERT INTO users (id, username, display_name, password_hash, role, created_at, icon, color) VALUES ('u1', 'u1', 'U1', 'x', 'user', 1, 'fox', '#123456'), ('u2', 'u2', 'U2', 'x', 'user', 1, 'fox', '#123456')");
    db.run("INSERT INTO project_members (project_id, user_id, role, added_by, created_at, allow_clone) VALUES ('p1', 'u1', 'editor', 'u2', 111, 1), ('p1', 'u2', 'viewer', NULL, 222, 0), ('p2', 'u1', 'commenter', 'u2', 333, 0)");
    expect(() => db.run("INSERT INTO project_members (project_id, user_id, role, created_at) VALUES ('p3', 'u1', 'manager', 1)")).toThrow(/CHECK|constraint/i); // before: refused
    migrate(db);
    expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 9 });
    expect(db.query("SELECT project_id, user_id, role, added_by, created_at, allow_clone FROM project_members ORDER BY created_at").all()).toEqual([
      { project_id: "p1", user_id: "u1", role: "editor", added_by: "u2", created_at: 111, allow_clone: 1 },
      { project_id: "p1", user_id: "u2", role: "viewer", added_by: null, created_at: 222, allow_clone: 0 },
      { project_id: "p2", user_id: "u1", role: "commenter", added_by: "u2", created_at: 333, allow_clone: 0 },
    ]);
    db.run("INSERT INTO project_members (project_id, user_id, role, created_at) VALUES ('p3', 'u1', 'manager', 1)");
    expect(() => db.run("INSERT INTO project_members (project_id, user_id, role, created_at) VALUES ('p3', 'u2', 'owner', 1)")).toThrow(/CHECK|constraint/i);
    expect(() => db.run("INSERT INTO project_members (project_id, user_id, role, created_at) VALUES ('p3', 'u1', 'viewer', 1)")).toThrow(/UNIQUE|PRIMARY|constraint/i); // primary key kept
    expect(db.query("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'project_members_user'").all()).toHaveLength(1);
    expect(() => db.run("INSERT INTO share_links (id, project_id, token_hash, role, created_at) VALUES ('l1', 'p1', 'h', 'manager', 1)")).toThrow(/CHECK|constraint/i); // links can never be manager
  });
});

describe("what a manager can do", () => {
  test("members: add, change (other managers included), remove; the list says what the caller may do per row", async () => {
    const { core, f } = await setup();
    // the list for the manager
    let list = await json(await members(core, "mona", f.pid));
    expect(list.canManageMembers).toBe(true);
    expect(list.owner).toMatchObject({ username: "alice" });
    const row = (u: string) => list.members.find((m: { username: string }) => m.username === u);
    expect(row("mona")).toMatchObject({ role: "manager", canChange: false, canRemove: false }); // never their own row
    for (const u of ["eve", "carl", "vic", "dan"]) expect(row(u)).toMatchObject({ canChange: true, canRemove: true });
    // the owner sees everything as changeable
    list = await json(await members(core, "alice", f.pid));
    expect(list.canManageMembers).toBe(true);
    expect(list.members.every((m: { canChange: boolean; canRemove: boolean }) => m.canChange && m.canRemove)).toBe(true);
    // add a viewer, promote to editor, promote to manager, change another manager, remove
    expect((await put(core, "mona", f.pid, { username: "oscar", role: "viewer" })).status).toBe(200);
    expect(core.auth.access.memberRole(f.pid, core.ids.oscar!)).toBe("viewer");
    expect((await put(core, "mona", f.pid, { username: "oscar", role: "manager" })).status).toBe(200);
    expect(core.auth.access.memberRole(f.pid, core.ids.oscar!)).toBe("manager");
    expect((await put(core, "oscar", f.pid, { username: "oscar", role: "viewer" })).status).toBe(403); // a manager cannot change their own role
    expect((await put(core, "oscar", f.pid, { username: "mona", role: "editor" })).status).toBe(200); // another manager can demote mona
    expect(core.auth.access.memberRole(f.pid, core.ids.mona!)).toBe("editor");
    expect((await members(core, "mona", f.pid)).status).toBe(403); // ... and she is an editor now: no longer allowed to look
    expect((await put(core, "alice", f.pid, { username: "mona", role: "manager" })).status).toBe(200);
    const removed = await core.as("mona", `/api/projects/${f.pid}/members/${core.ids.vic}`, { method: "DELETE" });
    expect(removed.status).toBe(200);
    expect((await json(removed)).members.some((m: { username: string }) => m.username === "vic")).toBe(false);
    expect((await core.as("mona", `/api/projects/${f.pid}/members/${core.ids.mona}`, { method: "DELETE" })).status).toBe(403); // not their own membership either
    expect(core.auth.access.memberRole(f.pid, core.ids.mona!)).toBe("manager");
  });

  test("share links and invites (project invites may carry manager); links can never be manager", async () => {
    const { core, f } = await setup();
    const link = await core.as("mona", `/api/projects/${f.pid}/shares`, { json: { role: "editor", label: "by mona" } });
    expect(link.status).toBe(201);
    const made = await json(link);
    expect(made.link.createdBy.displayName).toBe("mona");
    expect((await core.as("mona", `/api/projects/${f.pid}/shares`)).status).toBe(200);
    expect((await core.as("mona", `/api/projects/${f.pid}/shares`, { json: { role: "manager" } })).status).toBe(400);
    expect((await core.as("alice", `/api/projects/${f.pid}/shares`, { json: { role: "manager" } })).status).toBe(400);
    expect((await core.as("mona", `/api/projects/${f.pid}/shares/${made.link.id}`, { method: "PATCH", json: { role: "manager" } })).status).toBe(400);
    expect((await core.as("mona", `/api/projects/${f.pid}/shares/${made.link.id}`, { method: "PATCH", json: { role: "commenter", label: "renamed" } })).status).toBe(200);
    expect(() => core.auth.shares.create({ projectId: f.pid, role: "manager" as never, requireAccount: false, allowClone: false, expiresAt: null, maxUses: null, createdBy: null })).toThrow(/CHECK|constraint/i);
    // a guest through that link is an editor, never a manager
    const guest = await join(core, made.token);
    expect(guest.status).toBe(200);
    expect((await json(guest)).role).toBe("commenter");
    expect((await core.as("mona", `/api/projects/${f.pid}/shares/${made.link.id}`, { method: "PATCH", json: { revoked: true } })).status).toBe(200);
    expect((await core.as("mona", `/api/projects/${f.pid}/shares/${made.link.id}`, { method: "DELETE" })).status).toBe(200);
    // invites
    const inv = await core.as("mona", "/api/admin/invites", { json: { projectId: f.pid, projectRole: "manager", note: "new admin" } });
    expect(inv.status).toBe(201);
    const invite = await json(inv);
    expect(invite.invite.projectRole).toBe("manager");
    const reg = await core.as(null, `/api/invites/${invite.token}/register`, { json: { username: "newadmin", password: PASSWORD }, headers: freshIp() });
    expect(reg.status).toBe(201);
    expect(core.auth.access.memberRole(f.pid, core.auth.users.byUsername("newadmin")!.id)).toBe("manager");
    expect((await core.as("eve", "/api/admin/invites", { json: { projectId: f.pid, projectRole: "viewer" } })).status).toBe(403); // editors cannot invite to a project
    expect((await core.as("oscar", "/api/admin/invites", { json: { projectId: f.pid } })).status).toBe(404);
    // an invite stops being usable once its issuer cannot manage the project any more
    const inv2 = await json(await core.as("mona", "/api/admin/invites", { json: { projectId: f.pid, projectRole: "editor" } }));
    await put(core, "alice", f.pid, { username: "mona", role: "editor" });
    expect(await json(await core.as(null, `/api/invites/${inv2.token}`, { headers: freshIp() }))).toEqual({ valid: false, reason: "unavailable" });
  });

  test("rename, main file, versions (delete and prune), clone, editing; transfer and delete stay with the owner", async () => {
    const { core, f } = await setup();
    expect((await core.as("mona", `/api/projects/${f.pid}`, { method: "PATCH", json: { name: "Renamed by a manager" } })).status).toBe(200);
    await core.as("mona", `/api/projects/${f.pid}/files/other.typ`, { method: "PUT", body: "= other", headers: { "content-type": "text/plain" } });
    expect((await core.as("mona", `/api/projects/${f.pid}`, { method: "PATCH", json: { mainFile: "other.typ" } })).status).toBe(200);
    expect((await json(await core.as("mona", `/api/projects/${f.pid}`))).mainFile).toBe("other.typ");
    age(core, f.vid, 5 * 60_000);
    expect((await core.as("mona", `/api/projects/${f.pid}/versions/${f.vid}`, { method: "DELETE" })).status).toBe(200);
    expect((await core.as("mona", `/api/projects/${f.pid}/versions/prune`, { json: { keepLast: 0, olderThanDays: 0, dryRun: true } })).status).toBe(200);
    expect((await core.as("mona", `/api/projects/${f.pid}/clone`, { json: {} })).status).toBe(201);
    expect((await core.as("mona", `/api/projects/${f.pid}/threads`, { json: { kind: "comment", file: "main.typ", from: 0, to: 3, text: "hi" } })).status).toBe(201);
    // owner-only
    expect((await core.as("mona", `/api/projects/${f.pid}`, { method: "DELETE" })).status).toBe(403);
    expect((await core.as("mona", `/api/projects/${f.pid}/transfer`, { json: { username: "mona" } })).status).toBe(403);
    expect((await core.as("mona", `/api/projects/${f.pid}/usage`)).status).toBe(403);
    expect((await core.as("mona", `/api/projects/${f.pid}/threads/${f.tid}`, { method: "DELETE" })).status).toBe(403); // other people's comments
    expect(core.auth.access.ownerOf(f.pid)).toBe(core.ids.alice!);
    expect((await core.as("alice", `/api/projects/${f.pid}/usage`)).status).toBe(200);
    // an editor can do none of the manager things
    for (const [m, path, body] of [["PATCH", "", { name: "x" }], ["POST", "/shares", { role: "viewer" }], ["PUT", "/members", { username: "oscar", role: "viewer" }], ["POST", "/versions/prune", { keepLast: 0, olderThanDays: 0 }]] as const) {
      expect([m + path, (await core.as("eve", `/api/projects/${f.pid}${path}`, { method: m, json: body })).status]).toEqual([m + path, 403]);
    }
  });

  test("access: manager role, canManage, canDelete / canTransfer only for owners and admins; project JSON carries the role", async () => {
    const { core, f } = await setup();
    const acc = async (who: string) => json(await core.as(who, `/api/projects/${f.pid}/access`));
    expect(await acc("mona")).toMatchObject({ role: "manager", canEdit: true, canComment: true, canManage: true, canDelete: false, canTransfer: false, canClone: true });
    expect(await acc("alice")).toMatchObject({ role: "owner", canDelete: true, canTransfer: true });
    expect(await acc("admin")).toMatchObject({ role: "owner", canDelete: true, canTransfer: true, viaAdmin: true });
    expect(await acc("eve")).toMatchObject({ role: "editor", canManage: false, canDelete: false, canTransfer: false });
    const listed = (await json<any[]>(await core.as("mona", "/api/projects"))).find((p) => p.id === f.pid);
    expect(listed).toMatchObject({ role: "manager", ownerName: "alice" });
    expect((await json(await core.as("mona", `/api/projects/${f.pid}`))).role).toBe("manager");
  });

  test("an instance admin stays owner-equivalent even when listed as a (viewer) member", async () => {
    const { core, f } = await setup();
    expect((await put(core, "alice", f.pid, { username: "admin", role: "viewer" })).status).toBe(200);
    const acc = await json(await core.as("admin", `/api/projects/${f.pid}/access`));
    expect(acc).toMatchObject({ role: "owner", canManage: true, canDelete: true, canTransfer: true });
    expect((await core.as("admin", `/api/projects/${f.pid}/shares`, { json: { role: "viewer" } })).status).toBe(201);
  });
});

describe("a manager cannot escalate", () => {
  test("no manager grant through links, no ownership grab, the owner cannot be removed or re-added as a member", async () => {
    const { core, f } = await setup();
    expect((await put(core, "mona", f.pid, { username: "alice", role: "viewer" })).status).toBe(400); // the owner is not a member row
    expect((await core.as("mona", `/api/projects/${f.pid}/members/${core.ids.alice}`, { method: "DELETE" })).status).toBe(404);
    expect(core.auth.access.ownerOf(f.pid)).toBe(core.ids.alice!);
    expect((await put(core, "mona", f.pid, { username: "mona", role: "viewer" })).status).toBe(403);
    expect((await put(core, "mona", f.pid, { username: "eve", role: "owner" })).status).toBe(400); // not a role a member can have
    expect((await core.as("mona", `/api/projects/${f.pid}/transfer`, { json: { username: "mona" } })).status).toBe(403);
    // an editor / commenter / viewer cannot promote anybody (or themselves)
    for (const who of ["eve", "carl", "vic"]) {
      expect([who, (await put(core, who, f.pid, { username: who, role: "manager" })).status]).toEqual([who, 403]);
      expect([who, core.auth.access.memberRole(f.pid, core.ids[who]!)]).not.toEqual([who, "manager"]);
    }
    // a guest session can never hold manager (links are viewer / commenter / editor)
    const g = makeGuest(core, f.pid, "editor");
    expect((await core.as(null, `/api/projects/${f.pid}/members`, { headers: { cookie: g.cookie } })).status).toBe(403);
    expect((await json(await core.as(null, `/api/projects/${f.pid}/access`, { headers: { cookie: g.cookie } }))).role).toBe("editor");
  });

  test("IDOR: a manager of project A has no rights at all on project B", async () => {
    const { core, f } = await setup();
    const owner = core.auth.users.byUsername("alice")!;
    const b = await core.store.createProject({ name: "B", templateId: "blank", ownerId: owner.id });
    for (const [method, path, body] of [
      ["GET", "/members", undefined], ["PUT", "/members", { username: "oscar", role: "viewer" }], ["GET", "/shares", undefined], ["POST", "/shares", { role: "viewer" }],
      ["PATCH", "", { name: "x" }], ["GET", "/access", undefined], ["POST", "/versions/prune", { keepLast: 0, olderThanDays: 0 }], ["GET", "/usage", undefined], ["DELETE", "", undefined],
    ] as const) {
      const r = await core.as("mona", `/api/projects/${b.id}${path}`, { method, ...(body ? { json: body } : {}) });
      expect([method + path, r.status]).toEqual([method + path, 404]);
    }
    expect((await core.as("mona", "/api/admin/invites", { json: { projectId: b.id } })).status).toBe(404);
    expect((await json<any[]>(await core.as("mona", "/api/projects"))).map((p) => p.id)).not.toContain(b.id);
    expect(core.auth.access.memberRole(b.id, core.ids.mona!)).toBeNull();
    void f;
  });
});

describe("audit trail of role changes", () => {
  test("member and share changes by a manager are recorded with the actor's role", async () => {
    const { core, f } = await setup();
    await put(core, "mona", f.pid, { username: "oscar", role: "viewer" });
    await put(core, "mona", f.pid, { username: "oscar", role: "editor" });
    await core.as("mona", `/api/projects/${f.pid}/members/${core.ids.oscar}`, { method: "DELETE" });
    const link = await json(await core.as("mona", `/api/projects/${f.pid}/shares`, { json: { role: "viewer" } }));
    await core.as("mona", `/api/projects/${f.pid}/shares/${link.link.id}`, { method: "PATCH", json: { revoked: true } });
    await core.as("mona", "/api/admin/invites", { json: { projectId: f.pid, projectRole: "manager" } });
    await put(core, "alice", f.pid, { username: "carl", role: "viewer" });
    await core.as("alice", `/api/projects/${f.pid}/transfer`, { json: { username: "eve", keepAccess: true, keepAccessRole: "manager" } });
    const log = (kind: string) => core.auth.audit.list({ kind, limit: 50 }).filter((e) => e.target === f.pid).reverse();
    const sets = log("member_set").filter((e) => (e.detail as any).user === "oscar" || (e.detail as any).user === "carl");
    expect(sets.map((e) => (e.detail as any))).toMatchObject([
      { user: "oscar", role: "viewer", previousRole: null, change: "added", actorRole: "manager" },
      { user: "oscar", role: "editor", previousRole: "viewer", change: "changed", actorRole: "manager" },
      { user: "carl", role: "viewer", previousRole: "commenter", change: "changed", actorRole: "owner" },
    ]);
    expect(log("member_remove").at(-1)!.detail).toMatchObject({ userId: core.ids.oscar, previousRole: "editor", actorRole: "manager" });
    expect(log("share_create").at(-1)!.detail).toMatchObject({ role: "viewer", actorRole: "manager" });
    expect(log("share_revoke").at(-1)!.detail).toMatchObject({ actorRole: "manager" });
    expect(log("invite_create").at(-1)!.detail).toMatchObject({ projectRole: "manager", actorRole: "manager" });
    expect(log("project_transfer").at(-1)!.detail).toMatchObject({ keepAccess: "manager", actorRole: "owner", to: core.ids.eve });
    expect(core.auth.access.memberRole(f.pid, core.ids.alice!)).toBe("manager"); // the previous owner stays as manager
    expect(core.auth.access.ownerOf(f.pid)).toBe(core.ids.eve!);
  });

  test("transfer: keepAccess true keeps the previous owner as editor (default), as manager with keepAccessRole, or not at all", async () => {
    const { core } = await setup();
    const mk = async (name: string) => (await core.store.createProject({ name, templateId: "blank", ownerId: core.ids.alice! })).id;
    const run = async (body: Record<string, unknown>) => { const id = await mk("t"); const r = await core.as("alice", `/api/projects/${id}/transfer`, { json: { username: "oscar", ...body } }); expect(r.status).toBe(200); return core.auth.access.memberRole(id, core.ids.alice!); };
    expect(await run({ keepAccess: true })).toBe("editor");
    expect(await run({ keepAsEditor: true })).toBe("editor");
    expect(await run({ keepAccess: true, keepAccessRole: "manager" })).toBe("manager");
    expect(await run({ keepAccess: "manager" })).toBe("manager");
    expect(await run({ keepAccess: "viewer" })).toBe("viewer");
    expect(await run({})).toBeNull();
    expect(await run({ keepAccess: false, keepAccessRole: "manager" })).toBeNull();
  });
});

describe("tokens, websockets, quota", () => {
  async function mcp(core: AccountsCore, server: { port: number }, who: string, scope: "read" | "write", projectId?: string) {
    const tok = await json<{ token: string }>(await core.as(who, "/api/account/tokens", { json: { label: `${who}-${scope}`, scope, ...(projectId ? { projectId } : {}) } }));
    const client = new Client({ name: "t", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:${server.port}/mcp`), { requestInit: { headers: { authorization: `Bearer ${tok.token}` } } }));
    cleanups.push(() => void client.close());
    const call = async (name: string, args: Record<string, unknown>) => { const r = await client.callTool({ name, arguments: args }); return { isError: r.isError === true, text: (r.content as { text?: string }[]).map((x) => x.text ?? "").join("\n") }; };
    const tools = async () => (await client.listTools()).tools.map((t) => t.name);
    return { call, tools };
  }

  test("a token carries its owner's CURRENT project role (manager write token manages; read token is a viewer; an editor's token cannot rename)", async () => {
    const { core, f } = await setup();
    const server = serve(core.app, 0);
    cleanups.push(() => server.stop(true));
    const m = await mcp(core, server, "mona", "write");
    expect((await m.call("rename_project", { project: f.pid, name: "renamed through MCP" })).isError).toBe(false);
    expect((await core.store.getProject(f.pid))!.name).toBe("renamed through MCP");
    expect((await m.call("set_main_file", { project: f.pid, path: "main.typ" })).isError).toBe(false);
    expect((await m.call("write_file", { project: f.pid, path: "m.typ", content: "= m" })).isError).toBe(false);
    expect((await m.call("delete_project", { project: f.pid })).isError).toBe(true); // owner-only
    expect(await core.store.getProject(f.pid)).not.toBeNull();
    const e = await mcp(core, server, "eve", "write");
    const denied = await e.call("rename_project", { project: f.pid, name: "nope" });
    expect(denied.isError).toBe(true);
    expect((await core.store.getProject(f.pid))!.name).toBe("renamed through MCP");
    const r = await mcp(core, server, "mona", "read");
    expect(await r.tools()).not.toContain("rename_project"); // read tokens: viewer, no write tools
    expect((await r.call("read_file", { project: f.pid, path: "main.typ" })).isError).toBe(false);
    // demoted: the SAME token loses the rights at once
    await put(core, "alice", f.pid, { username: "mona", role: "editor" });
    expect((await m.call("rename_project", { project: f.pid, name: "again" })).isError).toBe(true);
    await put(core, "alice", f.pid, { username: "mona", role: "manager" });
    // restricted to another project: no access to this one
    const other = await core.store.createProject({ name: "Other", templateId: "blank", ownerId: core.ids.mona! });
    const restricted = await mcp(core, server, "mona", "write", other.id);
    expect((await restricted.call("read_file", { project: f.pid, path: "main.typ" })).isError).toBe(true);
  });

  test("websockets: a manager writes exactly like an editor; losing the role reaches the open socket at once", async () => {
    const { core, f } = await setup();
    const server = serve(core.app, 0);
    cleanups.push(() => server.stop(true));
    wsTuning.noticeEveryMs = 0;
    const open = (who: string) => {
      const headers = { cookie: core.cookieFor(who), origin: `http://localhost:${server.port}` };
      class S extends WebSocket { constructor(url: string | URL) { super(url, { headers } as never); } }
      const doc = new Y.Doc();
      const provider = new WebsocketProvider(`ws://localhost:${server.port}/ws/yjs`, f.pid, doc, { WebSocketPolyfill: S as never, disableBc: true });
      const denied: string[] = [];
      provider.messageHandlers[2] = (_e: unknown, dec: decoding.Decoder, p: WebsocketProvider) => { authProtocol.readAuthMessage(dec, p.doc, (_d: Y.Doc, reason: string) => denied.push(reason)); };
      cleanups.push(() => provider.destroy());
      return { doc, denied, synced: until(() => provider.synced) };
    };
    const mona = open("mona"), vic = open("vic");
    await Promise.all([mona.synced, vic.synced]);
    expect(mona.denied).toEqual([]); // no read-only notice for a manager
    getFiles(mona.doc).get("main.typ")!.insert(0, "manager typed\n");
    await until(async () => ((await core.store.readText(f.pid, "main.typ")) ?? "").startsWith("manager typed"));
    getFiles(vic.doc).get("main.typ")!.insert(0, "viewer typed\n");
    await until(() => vic.denied.includes("read-only:viewer"));
    // demote the manager to viewer while connected
    await put(core, "alice", f.pid, { username: "mona", role: "viewer" });
    await until(() => mona.denied.includes("read-only:viewer"), 8000);
    const before = (await core.store.readText(f.pid, "main.typ"))!;
    getFiles(mona.doc).get("main.typ")!.insert(0, "after demotion\n");
    await sleep(400);
    expect(await core.store.readText(f.pid, "main.typ")).toBe(before);
  });

  test("storage is charged to the OWNER, whoever (a manager included) adds the data", async () => {
    const { core, f } = await setup();
    const used = async (who: string) => (await json(await core.as(who, "/api/account/usage"))).usedBytes as number;
    const ownerBefore = await used("alice"), managerBefore = await used("mona");
    const data = crypto.getRandomValues(new Uint8Array(400_000));
    expect((await core.as("mona", `/api/projects/${f.pid}/assets/big.bin`, { method: "PUT", body: data, headers: { "content-type": "application/octet-stream" } })).status).toBe(200);
    expect(await used("alice")).toBeGreaterThanOrEqual(ownerBefore + 400_000);
    expect(await used("mona")).toBe(managerBefore); // not the manager's own quota
    // and the owner's limit is what refuses the manager
    core.db.query("UPDATE users SET storage_quota_bytes = ? WHERE username = 'alice'").run(ownerBefore + 500_000);
    const refused = await core.as("mona", `/api/projects/${f.pid}/assets/more.bin`, { method: "PUT", body: crypto.getRandomValues(new Uint8Array(300_000)), headers: { "content-type": "application/octet-stream" } });
    expect(refused.status).toBe(413);
    const err = (await json(refused)).error;
    expect(err.code).toBe("quota_exceeded");
    expect(err.details.owner).toMatchObject({ displayName: "alice" });
  });
});

const join = (core: AccountsCore, token: string) => core.as(null, `/api/shares/${token}/join`, { json: {}, headers: freshIp() });
