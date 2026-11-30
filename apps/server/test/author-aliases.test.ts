import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import * as Y from "yjs";
import { getAuthors, type ProjectAuthors } from "@typst-collab/shared";
import { makeAccounts, makeGuest, seedProject, seedUsers, type AccountsCore } from "./auth-helpers";
import { makeCore } from "./helpers";

setDefaultTimeout(30_000);
const cleanups: (() => void)[] = [];
afterEach(() => { for (const c of cleanups.splice(0).reverse()) { try { c(); } catch { /* gone */ } } });
const json = async <T = any>(r: Response) => (await r.json()) as T;

/** A project whose document knows these authors (as the web app registers them on first edit). */
async function setup() {
  const core = await makeAccounts({ modules: false });
  cleanups.push(() => core.cleanup());
  await seedUsers(core);
  const f = await seedProject(core);
  const l = core.store.docs.acquire(f.pid);
  core.store.docs.transact(l, "server", undefined, () => {
    const a = getAuthors(l.doc);
    a.set("1001", { id: "h:brian1", name: "Brian", icon: "fox", color: "#112233", kind: "human", at: 10 });
    a.set("1002", { id: "h:brian2", name: "Brian", icon: "owl", color: "#223344", kind: "human", at: 20 });
    a.set("1003", { id: `u:${core.ids.eve}`, name: "stale name in the doc", icon: "cat", color: "#334455", kind: "human", at: 30 });
    a.set("1004", { id: "g:link1:Gina", name: "Gina", icon: "fox", color: "#445566", kind: "human", at: 40 });
    a.set("1005", { id: `agent:${core.ids.eve}:bot`, name: "bot (agent)", icon: "robot", color: "#556677", kind: "agent", ownerName: "eve", at: 50 });
    a.set("1006", { id: "h:brian1", name: "Brian B.", icon: "fox", color: "#112233", kind: "human", at: 60 }); // a later entry of the same id wins
  }, { serverClient: true });
  l.doc.transact(() => { const u = new Y.Map<unknown>(); u.set("ids", new Y.Array()); u.set("ds", new Y.Array()); l.doc.getMap("users").set("Old Daniel", u); }, "server"); // PermanentUserData name without an `authors` entry
  cleanups.push(() => core.store.docs.release(l));
  return { core, f };
}
const get = async (core: AccountsCore, who: string | null, pid: string, headers?: Record<string, string>) => json<ProjectAuthors>(await core.as(who, `/api/projects/${pid}/authors`, { headers }));
const put = (core: AccountsCore, who: string, pid: string, body: unknown) => core.as(who, `/api/projects/${pid}/authors/aliases`, { method: "PUT", json: body });

describe("GET /authors", () => {
  test("lists every author with its kind; accounts show the CURRENT profile; the server bucket is always there; guests can read", async () => {
    const { core, f } = await setup();
    const r = await get(core, "vic", f.pid);
    const by = Object.fromEntries(r.authors.map((a) => [a.id, a]));
    expect(by["h:brian1"]).toMatchObject({ name: "Brian B.", kind: "human", lastSeenAt: 60 });
    expect(by["h:brian2"]).toMatchObject({ name: "Brian", kind: "human" });
    expect(by[`u:${core.ids.eve}`]).toMatchObject({ name: "eve", kind: "account", userId: core.ids.eve }); // not "stale name in the doc"
    expect(by["g:link1:Gina"]).toMatchObject({ kind: "guest" });
    expect(by[`agent:${core.ids.eve}:bot`]).toMatchObject({ kind: "agent", ownerName: "eve" });
    expect(by["n:Old Daniel"]).toMatchObject({ kind: "human", name: "Old Daniel" });
    expect(by["~server"]).toMatchObject({ kind: "server", name: "Server / agent" });
    expect(r.aliases).toEqual([]);
    const g = makeGuest(core, f.pid, "viewer");
    expect((await get(core, null, f.pid, { cookie: g.cookie })).authors.length).toBe(r.authors.length);
  });
});

describe("PUT /authors/aliases", () => {
  test("set, replace, idempotent, clear (PUT null and DELETE); the response is the full listing with the target resolved now", async () => {
    const { core, f } = await setup();
    let r = await json<ProjectAuthors>(await put(core, "alice", f.pid, { fromId: "h:brian2", to: { userId: core.ids.eve } }));
    expect(r.aliases).toMatchObject([{ fromId: "h:brian2", toUserId: core.ids.eve, toName: "eve", createdBy: core.ids.alice }]);
    const again = await json<ProjectAuthors>(await put(core, "alice", f.pid, { fromId: "h:brian2", to: { userId: core.ids.eve } }));
    expect(again.aliases[0]!.createdAt).toBe(r.aliases[0]!.createdAt); // untouched
    r = await json(await put(core, "alice", f.pid, { fromId: "h:brian2", to: { authorId: "h:brian1" } })); // replace: merge into the other Brian
    expect(r.aliases).toMatchObject([{ fromId: "h:brian2", toAuthorId: "h:brian1", toName: "Brian B." }]);
    r = await json(await put(core, "alice", f.pid, { fromId: "~server", to: { userId: core.ids.alice } }));
    expect(r.aliases.map((a) => a.fromId).sort()).toEqual(["h:brian2", "~server"]);
    r = await json(await put(core, "alice", f.pid, { fromId: "~server", to: null }));
    expect(r.aliases.map((a) => a.fromId)).toEqual(["h:brian2"]);
    const del = await core.as("alice", `/api/projects/${f.pid}/authors/aliases/${encodeURIComponent("h:brian2")}`, { method: "DELETE" });
    expect((await json<ProjectAuthors>(del)).aliases).toEqual([]);
    expect((await put(core, "alice", f.pid, { fromId: "h:brian2", to: null })).status).toBe(200); // clearing nothing is fine
    // the accounts' alias keeps following the user's profile
    await put(core, "alice", f.pid, { fromId: "h:brian1", to: { authorId: `u:${core.ids.eve}` } });
    core.db.query("UPDATE users SET display_name = 'Eve Renamed' WHERE username = 'eve'").run();
    expect((await get(core, "vic", f.pid)).aliases[0]).toMatchObject({ toUserId: core.ids.eve, toName: "Eve Renamed" }); // `u:<id>` is stored as a user target
  });

  test("who may: owner, manager and instance admin yes; editor, commenter, viewer, guests no; strangers 404; another project 404", async () => {
    const { core, f } = await setup();
    const body = { fromId: "h:brian1", to: { userId: core.ids.alice } };
    for (const who of ["alice", "mona", "admin"]) expect([who, (await put(core, who, f.pid, body)).status]).toEqual([who, 200]);
    for (const who of ["eve", "carl", "vic"]) expect([who, (await put(core, who, f.pid, body)).status]).toEqual([who, 403]);
    expect((await put(core, "oscar", f.pid, body)).status).toBe(404);
    const g = makeGuest(core, f.pid, "editor");
    expect((await core.as(null, `/api/projects/${f.pid}/authors/aliases`, { method: "PUT", json: body, headers: { cookie: g.cookie } })).status).toBe(403);
    const other = await core.store.createProject({ name: "B", templateId: "blank", ownerId: core.ids.alice! });
    expect((await put(core, "mona", other.id, body)).status).toBe(404); // a manager of A has nothing on B
    expect((await core.as("mona", `/api/projects/${other.id}/authors`)).status).toBe(404);
    expect((await core.as("eve", `/api/projects/${f.pid}/authors/aliases/h%3Abrian1`, { method: "DELETE" })).status).toBe(403);
  });

  test("account and agent text can never be re-assigned; unknown authors; targets must be people on the project; no cycles or chains", async () => {
    const { core, f } = await setup();
    const code = async (body: unknown) => { const r = await put(core, "alice", f.pid, body); return [r.status, r.status === 200 ? "ok" : (await json(r)).error.code]; };
    expect(await code({ fromId: `u:${core.ids.eve}`, to: { userId: core.ids.alice } })).toEqual([403, "author_not_reassignable"]);
    expect(await code({ fromId: `agent:${core.ids.eve}:bot`, to: { userId: core.ids.alice } })).toEqual([403, "author_not_reassignable"]);
    expect(await code({ fromId: "h:nobody", to: { userId: core.ids.alice } })).toEqual([404, "author_not_found"]);
    expect(await code({ fromId: "h:brian1", to: { userId: core.ids.oscar } })).toEqual([400, "target_not_on_project"]); // not a member
    expect(await code({ fromId: "h:brian1", to: { userId: "no-such-user" } })).toEqual([404, "user_not_found"]);
    core.auth.users.setDisabled(core.ids.dan!, true);
    expect(await code({ fromId: "h:brian1", to: { userId: core.ids.dan } })).toEqual([404, "user_not_found"]);
    expect(await code({ fromId: "h:brian1", to: { authorId: `agent:${core.ids.eve}:bot` } })).toEqual([400, "invalid_alias_target"]);
    expect(await code({ fromId: "h:brian1", to: { authorId: "~server" } })).toEqual([400, "invalid_alias_target"]);
    expect(await code({ fromId: "h:brian1", to: { authorId: "h:ghost" } })).toEqual([400, "invalid_alias_target"]);
    expect(await code({ fromId: "h:brian1", to: { userId: core.ids.admin } })).toEqual([200, "ok"]); // an instance admin is always a valid target
    // cycles and chains (brian1 -> admin is still stored: brian2 -> brian1 is flattened to brian2 -> admin, so it is no cycle until brian1 is free)
    await put(core, "alice", f.pid, { fromId: "h:brian1", to: null });
    expect(await code({ fromId: "h:brian2", to: { authorId: "h:brian1" } })).toEqual([200, "ok"]);
    expect(await code({ fromId: "h:brian1", to: { authorId: "h:brian2" } })).toEqual([409, "alias_cycle"]); // brian2 -> brian1 -> brian2
    expect(await code({ fromId: "h:brian1", to: { authorId: "h:brian1" } })).toEqual([409, "alias_cycle"]);
    // brian2 -> brian1; now brian1 -> eve: brian2 follows to eve in one hop
    expect(await code({ fromId: "h:brian1", to: { userId: core.ids.eve } })).toEqual([200, "ok"]);
    const r = await get(core, "alice", f.pid);
    expect(r.aliases.map((a) => [a.fromId, a.toUserId ?? a.toAuthorId]).sort()).toEqual([["h:brian1", core.ids.eve], ["h:brian2", core.ids.eve]].sort());
    expect((await put(core, "alice", f.pid, { fromId: "h:brian1" })).status).toBe(400); // `to` is required (null clears)
    expect((await put(core, "alice", f.pid, { fromId: "h:brian1", to: { userId: "x", authorId: "y" } })).status).toBe(400);
  });

  test("audit entries, the SSE `authors` event, and clean-up (project delete, user delete); transfer keeps aliases", async () => {
    const { core, f } = await setup();
    const events: string[] = [];
    const off = core.store.subscribeActivity(f.pid, (e) => events.push(e.kind));
    cleanups.push(off);
    await put(core, "mona", f.pid, { fromId: "h:brian1", to: { userId: core.ids.eve } });
    await put(core, "mona", f.pid, { fromId: "h:brian1", to: { userId: core.ids.eve } }); // idempotent: no second event / audit entry
    await put(core, "mona", f.pid, { fromId: "h:brian1", to: null });
    await put(core, "mona", f.pid, { fromId: "h:brian1", to: null }); // nothing to clear
    expect(events.filter((k) => k === "authors")).toHaveLength(2);
    const log = (k: string) => core.auth.audit.list({ kind: k, limit: 20 }).filter((e) => e.target === f.pid);
    expect(log("author_alias_set")).toHaveLength(1);
    expect(log("author_alias_set")[0]!.detail).toMatchObject({ from: "h:brian1", to: { userId: core.ids.eve }, previous: null, actorRole: "manager" });
    expect(log("author_alias_clear")).toHaveLength(1);
    expect(log("author_alias_clear")[0]!.detail).toMatchObject({ from: "h:brian1", previous: { userId: core.ids.eve }, actorRole: "manager" });
    // transfer keeps them; deleting the target user deletes the alias; deleting the project deletes everything
    await put(core, "alice", f.pid, { fromId: "h:brian1", to: { userId: core.ids.eve } });
    await put(core, "alice", f.pid, { fromId: "h:brian2", to: { userId: core.ids.carl } });
    await core.as("alice", `/api/projects/${f.pid}/transfer`, { json: { username: "eve" } });
    expect((await get(core, "eve", f.pid)).aliases).toHaveLength(2);
    core.db.query("DELETE FROM users WHERE id = ?").run(core.ids.carl!);
    expect((await get(core, "eve", f.pid)).aliases.map((a) => a.fromId)).toEqual(["h:brian1"]);
    await core.as("eve", `/api/projects/${f.pid}`, { method: "DELETE" });
    expect(core.db.query("SELECT COUNT(*) AS n FROM project_author_aliases").get()).toEqual({ n: 0 });
  });

  test("clone and ZIP export do not carry aliases; the database refuses a row with two (or no) targets", async () => {
    const { core, f } = await setup();
    await put(core, "alice", f.pid, { fromId: "h:brian1", to: { userId: core.ids.eve } });
    const clone = await json(await core.as("alice", `/api/projects/${f.pid}/clone`, { json: {} }));
    expect(core.db.query("SELECT COUNT(*) AS n FROM project_author_aliases WHERE project_id = ?").get(clone.id)).toEqual({ n: 0 });
    const zip = new Uint8Array(await (await core.as("alice", `/api/projects/${f.pid}/export.zip`)).arrayBuffer());
    expect(new TextDecoder().decode(zip)).not.toContain("project_author_aliases");
    const bad = (a: string, b: string) => core.db.query(`INSERT INTO project_author_aliases (project_id, from_id, to_user_id, to_author_id, created_at) VALUES (?, 'x', ${a}, ${b}, 1)`).run(f.pid);
    expect(() => bad("NULL", "NULL")).toThrow(/CHECK|constraint/i);
    expect(() => bad(`'${core.ids.eve}'`, "'h:x'")).toThrow(/CHECK|constraint/i);
  });

  test("none mode: anyone may list and assign author to author; account targets are refused", async () => {
    const core = await makeCore();
    cleanups.push(() => core.cleanup());
    const p = await core.store.createProject({ name: "n" });
    const l = core.store.docs.acquire(p.id);
    core.store.docs.transact(l, "server", undefined, () => { getAuthors(l.doc).set("1", { id: "h:a", name: "A", icon: "fox", color: "#112233", kind: "human", at: 1 }); getAuthors(l.doc).set("2", { id: "h:b", name: "A", icon: "fox", color: "#112233", kind: "human", at: 2 }); }, { serverClient: true });
    cleanups.push(() => core.store.docs.release(l));
    expect((await json<ProjectAuthors>(await core.app.request(`/api/projects/${p.id}/authors`))).authors.map((a) => a.id)).toEqual(["h:a", "h:b", "~server"]);
    const set = (to: unknown) => core.app.request(`/api/projects/${p.id}/authors/aliases`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ fromId: "h:b", to }) });
    expect((await set({ authorId: "h:a" })).status).toBe(200);
    expect((await set({ userId: "u1" })).status).toBe(400);
  });
});
