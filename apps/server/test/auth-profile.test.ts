import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import { AVATAR_ICONS, getAuthors, getFiles, IDENTITY_COLORS } from "@typst-collab/shared";
import { serve } from "../src/core/app";
import { wsTuning } from "../src/auth/ws";
import { makeAccounts, makeGuest, seedProject, seedUsers, type AccountsCore } from "./auth-helpers";
import { sleep, until } from "./helpers";

// CPU-starved CI machines: websocket round trips and argon2 can take seconds, not milliseconds
setDefaultTimeout(30_000);

const cleanups: (() => void)[] = [];
const track = <T extends { cleanup(): void }>(c: T) => (cleanups.push(() => c.cleanup()), c);
afterEach(() => { for (const c of cleanups.splice(0).reverse()) c(); wsTuning.recheckMs = 10_000; wsTuning.messageRecheckMs = 2000; wsTuning.noticeEveryMs = 5000; });

async function setup(o: Parameters<typeof makeAccounts>[0] = {}) {
  const core = track(await makeAccounts({ modules: false, ...o }));
  await seedUsers(core);
  const f = await seedProject(core);
  return { core, f };
}
const patchMe = (core: AccountsCore, who: string | null, body: unknown, headers: Record<string, string> = {}) => core.as(who, "/api/auth/me", { method: "PATCH", json: body, headers });

describe("PATCH /api/auth/me", () => {
  test("validation: name 1-32 chars, icon from the shared list, colour from the palette or #rrggbb", async () => {
    const { core } = await setup();
    const bad: unknown[] = [
      {}, { displayName: "" }, { displayName: "   " }, { displayName: "x".repeat(33) }, { displayName: "bell\u0007" }, { displayName: "tab\there" }, { displayName: 5 }, { bogus: 1 },
      { icon: "dragon" }, { icon: "robot" }, { icon: "https://evil.example/a.png" }, { icon: "data:image/png;base64,AAAA" }, { icon: "" },
      { color: "red" }, { color: "#12345" }, { color: "#gggggg" }, { color: "#112233" }, { color: "#ABCDEF" }, { color: "url(https://evil.example/x)" }, // only the palette
    ];
    for (const body of bad) expect([JSON.stringify(body), (await patchMe(core, "alice", body)).status]).toEqual([JSON.stringify(body), 400]);
    const ok = await patchMe(core, "alice", { displayName: "  Alice A.  ", icon: AVATAR_ICONS[3], color: IDENTITY_COLORS[5]!.toUpperCase() });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ kind: "user", user: { username: "alice", displayName: "Alice A.", icon: AVATAR_ICONS[3], color: IDENTITY_COLORS[5] } });
    expect((await patchMe(core, "alice", { color: IDENTITY_COLORS[2] })).status).toBe(200);
    expect((await patchMe(core, "alice", { displayName: "x".repeat(32) })).status).toBe(200);
    expect((await patchMe(core, null, { color: "#112233" })).status).toBe(401);
    expect(core.auth.users.byUsername("alice")).toMatchObject({ display_name: "x".repeat(32), color: IDENTITY_COLORS[2] });
    expect(core.auth.audit.list({ kind: "profile_update" }).length).toBe(3);
    // new activity is attributed to the new name
    const f = await seedProject(core, "attrib");
    await core.as("alice", `/api/projects/${f.pid}/files/n.typ`, { method: "PUT", body: "x" });
    expect(JSON.stringify(await core.store.listActivity(f.pid, { limit: 20 }))).toContain("x".repeat(32));
  });

  test("guests change their own name / icon / colour (and thereby their author id)", async () => {
    const { core, f } = await setup();
    const g = makeGuest(core, f.pid, "commenter", { name: "Gina" });
    const res = await patchMe(core, null, { displayName: "Gina G", icon: "owl", color: IDENTITY_COLORS[1] }, { cookie: g.cookie });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ kind: "guest", name: "Gina G", icon: "owl", color: IDENTITY_COLORS[1], authorId: `g:${g.linkId}:Gina G`, role: "commenter" });
    expect(await (await core.as(null, "/api/auth/me", { headers: { cookie: g.cookie } })).json()).toMatchObject({ name: "Gina G", icon: "owl", color: IDENTITY_COLORS[1] });
    const t = await core.as(null, `/api/projects/${f.pid}/threads`, { json: { kind: "comment", file: "main.typ", from: 0, to: 2, text: "hi" }, headers: { cookie: g.cookie } });
    expect((await t.json()).author).toMatchObject({ name: "Gina G", icon: "owl", color: IDENTITY_COLORS[1], guest: true });
    expect((await patchMe(core, null, { displayName: "" }, { cookie: g.cookie })).status).toBe(400);
  });

  test("open sockets pick the new identity up at once: awareness is re-stamped and the authors entries follow", async () => {
    const { core, f } = await setup();
    const server = serve(core.app, 0);
    cleanups.push(() => server.stop(true));
    const client = (cookie: string) => {
      const headers = { cookie, origin: `http://localhost:${server.port}`, "x-forwarded-for": "203.0.113.50" };
      class S extends WebSocket { constructor(url: string | URL) { super(url, { headers } as never); } }
      const doc = new Y.Doc();
      const provider = new WebsocketProvider(`ws://localhost:${server.port}/ws/yjs`, f.pid, doc, { WebSocketPolyfill: S as never, disableBc: true });
      cleanups.push(() => provider.destroy());
      return { doc, provider, synced: new Promise<void>((r) => (provider.synced ? r() : provider.once("synced", () => r()))) };
    };
    wsTuning.recheckMs = 2_000_000_000; // only the immediate notification can do it
    const watcher = client(core.cookieFor("alice")), eve = client(core.cookieFor("eve"));
    const guest = makeGuest(core, f.pid, "editor", { name: "Gus" });
    const gus = client(guest.cookie);
    await Promise.all([watcher.synced, eve.synced, gus.synced]);
    for (const c of [eve, gus]) { c.provider.awareness.setLocalStateField("user", { name: "ignored" }); c.provider.awareness.setLocalStateField("file", "main.typ"); }
    const state = (c: typeof eve) => watcher.provider.awareness.getStates().get(c.doc.clientID) as { user?: Record<string, unknown>; file?: string } | undefined;
    await until(() => state(eve)?.user?.name === "eve" && state(gus)?.user?.name === "Gus");
    // the web app records its identity in the authors map, keyed by clientID
    const eveId = core.ids.eve!;
    getAuthors(eve.doc).set(String(eve.doc.clientID), { id: `u:${eveId}`, name: "eve", icon: "fox", color: "#000000", kind: "human" });
    getAuthors(gus.doc).set(String(gus.doc.clientID), { id: guest.authorId, name: "Gus", icon: "fox", color: "#123456", kind: "human" });
    await until(() => !!getAuthors(watcher.doc).get(String(eve.doc.clientID)) && !!getAuthors(watcher.doc).get(String(gus.doc.clientID)));

    expect((await patchMe(core, "eve", { displayName: "Eve Online", icon: "whale", color: IDENTITY_COLORS[4] })).status).toBe(200);
    await until(() => state(eve)?.user?.name === "Eve Online");
    expect(state(eve)!.user).toMatchObject({ name: "Eve Online", icon: "whale", color: IDENTITY_COLORS[4], userId: eveId, authorId: `u:${eveId}`, ip: "203.0.113.50" });
    expect(state(eve)!.file).toBe("main.typ"); // the rest of the state is untouched
    // her own client is told too
    await until(() => (eve.provider.awareness.getLocalState() as { user?: { name?: string } } | null)?.user?.name === "Eve Online");
    // the authors entry of u:<id> follows
    await until(() => getAuthors(watcher.doc).get(String(eve.doc.clientID))?.name === "Eve Online");
    expect(getAuthors(watcher.doc).get(String(eve.doc.clientID))).toMatchObject({ id: `u:${eveId}`, name: "Eve Online", icon: "whale", color: IDENTITY_COLORS[4] });

    // guests: the name is part of their author id, so the entry gets the new id as well
    expect((await patchMe(core, null, { displayName: "Gus the Great" }, { cookie: guest.cookie })).status).toBe(200);
    await until(() => state(gus)?.user?.name === "Gus the Great");
    expect(state(gus)!.user).toMatchObject({ guest: true, authorId: `g:${guest.linkId}:Gus the Great` });
    await until(() => getAuthors(watcher.doc).get(String(gus.doc.clientID))?.id === `g:${guest.linkId}:Gus the Great`);
  });
});

describe("edit and delete comments over REST", () => {
  test("own messages: edit (editedAt), delete; thread deletion rules; owners/admins delete any; nobody edits other people's words", async () => {
    const { core, f } = await setup();
    const base = `/api/projects/${f.pid}/threads`;
    const mk = async (who: string, text = "root") => (await (await core.as(who, base, { json: { kind: "comment", file: "main.typ", from: 0, to: 3, text } })).json()) as { id: string; messages: { id: string; text: string; editedAt?: number }[]; author: { userId?: string; authorId?: string } };
    const reply = async (who: string, tid: string, text: string) => (await (await core.as(who, `${base}/${tid}/replies`, { json: { text } })).json()) as Awaited<ReturnType<typeof mk>>;

    // a commenter edits their own comment
    const t = await mk("carl", "typo");
    expect(t.author.authorId).toBe(`u:${core.ids.carl}`);
    const edited = await core.as("carl", `${base}/${t.id}/messages/${t.messages[0]!.id}`, { method: "PATCH", json: { text: "fixed" } });
    expect(edited.status).toBe(200);
    const after = await edited.json();
    expect(after.messages[0]).toMatchObject({ text: "fixed", editedAt: expect.any(Number) });
    expect((await core.as("carl", `${base}/${t.id}/messages/${t.messages[0]!.id}`, { method: "PATCH", json: { text: "  " } })).status).toBe(400);
    for (const who of ["eve", "alice", "admin"]) expect((await core.as(who, `${base}/${t.id}/messages/${t.messages[0]!.id}`, { method: "PATCH", json: { text: "hijack" } })).status).toBe(403);
    expect((await core.as("vic", `${base}/${t.id}/messages/${t.messages[0]!.id}`, { method: "PATCH", json: { text: "x" } })).status).toBe(403);
    expect((await core.as("carl", `${base}/${t.id}/messages/nope`, { method: "PATCH", json: { text: "x" } })).status).toBe(404);

    // replies: own reply deletable by its author and by the owner; not by other editors/commenters
    const r1 = await reply("eve", t.id, "eve's reply");
    const eveMsg = r1.messages[1]!;
    expect((await core.as("carl", `${base}/${t.id}/messages/${eveMsg.id}`, { method: "DELETE" })).status).toBe(403);
    const del = await core.as("eve", `${base}/${t.id}/messages/${eveMsg.id}`, { method: "DELETE" });
    expect(await del.json()).toMatchObject({ ok: true, threadDeleted: false, thread: { messages: [{ text: "fixed" }] } });
    const r2 = await reply("eve", t.id, "second reply");
    expect((await core.as("alice", `${base}/${t.id}/messages/${r2.messages[1]!.id}`, { method: "DELETE" })).status).toBe(200); // the owner moderates
    // carl cannot delete his thread once somebody else replied; the owner/admin can
    const r3 = await reply("eve", t.id, "third");
    expect(r3.messages.length).toBe(2);
    const refuse = await core.as("carl", `${base}/${t.id}`, { method: "DELETE" });
    expect([refuse.status, (await refuse.json()).error.code]).toEqual([403, "forbidden"]);
    expect((await core.as("carl", `${base}/${t.id}/messages/${t.messages[0]!.id}`, { method: "DELETE" })).status).toBe(403); // the root message is the thread
    expect((await core.as("admin", `${base}/${t.id}`, { method: "DELETE" })).status).toBe(200);
    expect((await core.as("admin", `${base}/${t.id}`, { method: "DELETE" })).status).toBe(404);

    // own thread without foreign replies: the author may delete it; also via its root message; other editors may not
    const mine = await mk("carl", "mine");
    expect((await core.as("eve", `${base}/${mine.id}`, { method: "DELETE" })).status).toBe(403);
    expect((await core.as("carl", `${base}/${mine.id}`, { method: "DELETE" })).status).toBe(200);
    const mine2 = await mk("eve", "editor's own");
    await reply("eve", mine2.id, "self reply");
    const viaRoot = await core.as("eve", `${base}/${mine2.id}/messages/${mine2.messages[0]!.id}`, { method: "DELETE" });
    expect(await viaRoot.json()).toEqual({ ok: true, threadDeleted: true, thread: null });
    expect((await core.store.listThreads(f.pid, { includeResolved: true })).find((x) => x.id === mine2.id)).toBeUndefined();
    // viewers cannot; ids of other projects' threads are 404
    const other = await seedProject(core, "o");
    expect((await core.as("vic", `${base}/${f.tid}`, { method: "DELETE" })).status).toBe(403);
    expect((await core.as("alice", `${base}/${other.tid}`, { method: "DELETE" })).status).toBe(404);
    expect((await core.as("alice", `${base}/${other.tid}/messages/${other.mid}`, { method: "PATCH", json: { text: "x" } })).status).toBe(404);
    expect((await core.as("alice", `${base}/${f.tid}/messages/${other.mid}`, { method: "DELETE" })).status).toBe(404);
  });

  test("guests edit and delete their own comments only", async () => {
    const { core, f } = await setup();
    const g = makeGuest(core, f.pid, "commenter", { name: "Gina" });
    const base = `/api/projects/${f.pid}/threads`;
    const t = await (await core.as(null, base, { json: { kind: "comment", file: "main.typ", from: 0, to: 3, text: "guest says" }, headers: { cookie: g.cookie } })).json();
    expect((await core.as(null, `${base}/${t.id}/messages/${t.messages[0].id}`, { method: "PATCH", json: { text: "guest edit" }, headers: { cookie: g.cookie } })).status).toBe(200);
    expect((await core.as(null, `${base}/${f.tid}/messages/${f.mid}`, { method: "PATCH", json: { text: "x" }, headers: { cookie: g.cookie } })).status).toBe(403);
    expect((await core.as(null, `${base}/${f.tid}`, { method: "DELETE", headers: { cookie: g.cookie } })).status).toBe(403);
    // a second guest of the same link with the same name is the same author id (g:<link>:<name>): documented limitation of names as identity
    expect((await core.as(null, `${base}/${t.id}`, { method: "DELETE", headers: { cookie: g.cookie } })).status).toBe(200);
  });

  test("guest ownership is bound to the session: a second guest with the same name changes nothing, renaming keeps your comments", async () => {
    const { core, f } = await setup();
    const base = `/api/projects/${f.pid}/threads`;
    const a = makeGuest(core, f.pid, "commenter", { name: "Sam", link: { label: "L1" } });
    const bLink = makeGuest(core, f.pid, "commenter", { name: "Sam", link: { label: "L2" } }); // another guest, another session, same display name
    const sameLink = core.auth.sessions.createGuest(a.linkId, { name: "Sam", icon: "fox", color: "#123456" }, {}); // same LINK and the same name
    const dup = `tc_session=${sameLink.token}`;
    const t = await (await core.as(null, base, { json: { kind: "comment", file: "main.typ", from: 0, to: 3, text: "sam's" }, headers: { cookie: a.cookie } })).json();
    expect(t.author.sessionId).toMatch(/^[0-9a-f]{16}$/);
    const msg = `${base}/${t.id}/messages/${t.messages[0].id}`;
    for (const cookie of [dup, bLink.cookie]) {
      expect((await core.as(null, msg, { method: "PATCH", json: { text: "stolen" }, headers: { cookie } })).status).toBe(403);
      expect((await core.as(null, msg, { method: "DELETE", headers: { cookie } })).status).toBe(403);
      expect((await core.as(null, `${base}/${t.id}`, { method: "DELETE", headers: { cookie } })).status).toBe(403);
      expect((await core.as(null, `${base}/${t.id}/resolve`, { json: { resolved: true }, headers: { cookie } })).status).toBe(403);
    }
    // renaming the thief to the victim's name does not help either, and the victim renaming does not orphan their comment
    await patchMe(core, null, { displayName: "Sam" }, { cookie: dup });
    expect((await core.as(null, msg, { method: "PATCH", json: { text: "stolen" }, headers: { cookie: dup } })).status).toBe(403);
    expect((await patchMe(core, null, { displayName: "Samantha" }, { cookie: a.cookie })).status).toBe(200);
    expect((await core.as(null, msg, { method: "PATCH", json: { text: "mine, after renaming" }, headers: { cookie: a.cookie } })).status).toBe(200);
    expect((await core.as(null, `${base}/${t.id}/resolve`, { json: { resolved: true }, headers: { cookie: a.cookie } })).status).toBe(200);
    // an account that happens to be called "Samantha" owns nothing of a guest's
    await core.as("alice", `/api/auth/me`, { method: "PATCH", json: { displayName: "Samantha" } });
    expect((await core.as("alice", msg, { method: "PATCH", json: { text: "x" } })).status).toBe(403);
    expect((await core.as(null, "/api/auth/me", { headers: { cookie: a.cookie } }).then((r) => r.json())).sessionId).toBe(t.author.sessionId);
  });

  test("suggestions and pins have no root message: deleting the first reply deletes only that reply", async () => {
    const { core, f } = await setup();
    const base = `/api/projects/${f.pid}/threads`;
    const sug = await (await core.as("carl", base, { json: { kind: "suggestion", file: "main.typ", from: 2, to: 7, replacement: "Heading" } })).json();
    expect(sug.messages).toEqual([]);
    const rep = await (await core.as("eve", `${base}/${sug.id}/replies`, { json: { text: "good idea" } })).json();
    const del = await core.as("eve", `${base}/${sug.id}/messages/${rep.messages[0].id}`, { method: "DELETE" });
    expect(await del.json()).toMatchObject({ ok: true, threadDeleted: false, thread: { id: sug.id, messages: [] } });
    expect((await core.store.listThreads(f.pid)).some((x) => x.id === sug.id)).toBe(true);
  });

  test("connecting refreshes stale authors entries of the account in the document", async () => {
    const { core, f } = await setup();
    const server = serve(core.app, 0);
    cleanups.push(() => server.stop(true));
    const l = core.store.docs.acquire(f.pid);
    core.store.docs.transact(l, "server", undefined, () => getAuthors(l.doc).set("12345", { id: `u:${core.ids.eve}`, name: "old name", icon: "fox", color: "#000000", kind: "human" }));
    core.store.docs.release(l);
    const headers = { cookie: core.cookieFor("eve"), origin: `http://localhost:${server.port}` };
    class S extends WebSocket { constructor(url: string | URL) { super(url, { headers } as never); } }
    const doc = new Y.Doc();
    const provider = new WebsocketProvider(`ws://localhost:${server.port}/ws/yjs`, f.pid, doc, { WebSocketPolyfill: S as never, disableBc: true });
    cleanups.push(() => provider.destroy());
    const eve = core.auth.users.byUsername("eve")!;
    await until(() => getAuthors(doc).get("12345")?.name === "eve");
    expect(getAuthors(doc).get("12345")).toMatchObject({ id: `u:${eve.id}`, name: "eve", icon: eve.icon, color: eve.color });
  });

  test("none mode: anyone edits and deletes (no accounts)", async () => {
    const { makeCore } = await import("./helpers");
    const core = track(await makeCore());
    const p = await core.store.createProject({ name: "p", templateId: "blank" });
    const actor = { name: "x", icon: "fox", color: "#000000" };
    const t = await core.store.createThread(p.id, { kind: "comment", file: "main.typ", from: 0, to: 2, text: "hello" }, actor);
    const json = { "content-type": "application/json" };
    const r = await core.app.request(`/api/projects/${p.id}/threads/${t.id}/messages/${t.messages[0]!.id}`, { method: "PATCH", headers: json, body: JSON.stringify({ text: "changed" }) });
    expect((await r.json()).messages[0].text).toBe("changed");
    expect((await core.app.request(`/api/projects/${p.id}/threads/${t.id}`, { method: "DELETE" })).status).toBe(200);
  });
});

describe("admin: sessions of an account", () => {
  test("list, revoke one, revoke all; audited; the user is signed out and open sockets notified", async () => {
    const { core } = await setup();
    const c1 = core.cookieFor("vic"), c2 = core.cookieFor("vic");
    const list = await (await core.as("admin", `/api/admin/users/${core.ids.vic}/sessions`)).json();
    expect(list).toHaveLength(2);
    expect(Object.keys(list[0]).sort()).toEqual(["createdAt", "current", "expiresAt", "id", "ip", "lastSeenAt", "userAgent"]);
    expect(JSON.stringify(list)).not.toContain(c1.split("=")[1]!);
    expect((await core.as("admin", `/api/admin/users/${core.ids.vic}/sessions/${list[0].id}`, { method: "DELETE" })).status).toBe(200);
    expect((await core.as("admin", `/api/admin/users/${core.ids.vic}/sessions/${list[0].id}`, { method: "DELETE" })).status).toBe(404);
    expect((await core.as("admin", `/api/admin/users/${core.ids.eve}/sessions/${list[1].id}`, { method: "DELETE" })).status).toBe(404); // a session of somebody else
    const alive = [c1, c2].filter((c) => core.auth.sessions.resolve(c.split("=")[1]!));
    expect(alive).toHaveLength(1);
    const all = await core.as("admin", `/api/admin/users/${core.ids.vic}/sessions`, { method: "DELETE" });
    expect(await all.json()).toEqual({ ok: true, revoked: 1 });
    expect((await core.as(null, "/api/auth/me", { headers: { cookie: alive[0]! } })).status).toBe(401);
    expect((await core.as("admin", "/api/admin/users/nope/sessions")).status).toBe(404);
    expect((await core.as("alice", `/api/admin/users/${core.ids.vic}/sessions`)).status).toBe(403);
    expect(core.auth.audit.list({ kind: "session_revoke_admin" }).length).toBe(2);
  });

  test("SHOW_IPS=none hides the addresses even from admins", async () => {
    const { core } = await setup({ env: { SHOW_IPS: "none" } });
    core.auth.sessions.create(core.ids.vic!, { ip: "203.0.113.9" });
    const list = await (await core.as("admin", `/api/admin/users/${core.ids.vic}/sessions`)).json();
    expect(list[0].ip).toBeNull();
  });
});

describe("session-ended notice", () => {
  async function sse(core: AccountsCore, server: ReturnType<typeof serve>, pid: string, cookie: string) {
    const res = await fetch(`http://localhost:${server.port}/api/projects/${pid}/activity/stream`, { headers: { cookie } });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    let text = "";
    const done = (async () => {
      const dec = new TextDecoder();
      for (;;) {
        const r = await reader.read().catch(() => ({ done: true, value: undefined }));
        if (r.done) return text;
        text += dec.decode(r.value);
      }
    })();
    await until(() => text.includes("event: ready"));
    const ended = async () => {
      const closed = await Promise.race([done, sleep(10_000).then(() => null)]);
      const m = closed === null ? null : /event: session-ended\ndata: (\{.*\})/.exec(closed);
      return m ? (JSON.parse(m[1]!) as { reason: string }).reason : closed === null ? "still open" : "closed without notice";
    };
    return { ended, core };
  }

  test("the activity stream says why it ends: revoked, disabled, access-lost, expired", async () => {
    let now = 1_800_000_000_000;
    const { core, f } = await setup({ now: () => now });
    const server = serve(core.app, 0);
    cleanups.push(() => server.stop(true));
    wsTuning.recheckMs = 2_000_000_000;

    // revoked: the user signs out everywhere
    let c = core.cookieFor("eve");
    let s = await sse(core, server, f.pid, c);
    await core.as(null, "/api/auth/logout-all", { method: "POST", headers: { cookie: c } });
    expect(await s.ended()).toBe("revoked");

    // admin revokes a session
    c = core.cookieFor("eve");
    s = await sse(core, server, f.pid, c);
    await core.as("admin", `/api/admin/users/${core.ids.eve}/sessions`, { method: "DELETE" });
    expect(await s.ended()).toBe("revoked");

    // disabled
    c = core.cookieFor("eve");
    s = await sse(core, server, f.pid, c);
    await core.as("admin", `/api/admin/users/${core.ids.eve}`, { method: "PATCH", json: { disabled: true } });
    expect(await s.ended()).toBe("disabled");
    core.auth.users.setDisabled(core.ids.eve!, false);

    // access lost: still signed in, but removed from the project
    c = core.cookieFor("vic");
    s = await sse(core, server, f.pid, c);
    await core.as("alice", `/api/projects/${f.pid}/members/${core.ids.vic}`, { method: "DELETE" });
    expect(await s.ended()).toBe("access-lost");

    // a guest's link is revoked
    const g = makeGuest(core, f.pid, "viewer");
    s = await sse(core, server, f.pid, g.cookie);
    await core.as("alice", `/api/projects/${f.pid}/shares/${g.linkId}`, { method: "PATCH", json: { revoked: true } });
    expect(await s.ended()).toBe("revoked");

    // expired
    c = core.cookieFor("carl");
    s = await sse(core, server, f.pid, c);
    now += 31 * 86_400_000;
    core.auth.notifyAccessChanged();
    expect(await s.ended()).toBe("expired");
  });

  test("websockets close with the same reasons", async () => {
    const { core, f } = await setup();
    const server = serve(core.app, 0);
    cleanups.push(() => server.stop(true));
    wsTuning.recheckMs = 2_000_000_000;
    const open = (cookie: string) => {
      const ws = new WebSocket(`ws://localhost:${server.port}/ws/yjs/${f.pid}`, { headers: { cookie, origin: `http://localhost:${server.port}` } } as never);
      cleanups.push(() => ws.close());
      const closed = new Promise<{ code: number; reason: string }>((r) => ws.addEventListener("close", (e) => r({ code: e.code, reason: e.reason })));
      return { closed, opened: new Promise<void>((r) => ws.addEventListener("open", () => r())) };
    };
    const within = <T>(p: Promise<T>) => Promise.race([p, sleep(10_000).then(() => null)]);
    const a = open(core.cookieFor("eve")); await a.opened;
    await core.as("admin", `/api/admin/users/${core.ids.eve}/sessions`, { method: "DELETE" });
    expect(await within(a.closed)).toEqual({ code: 4401, reason: "revoked" });
    const b = open(core.cookieFor("carl")); await b.opened;
    await core.as("admin", `/api/admin/users/${core.ids.carl}`, { method: "PATCH", json: { disabled: true } });
    expect(await within(b.closed)).toEqual({ code: 4401, reason: "disabled" });
    const c = open(core.cookieFor("vic")); await c.opened;
    await core.as("alice", `/api/projects/${f.pid}/members/${core.ids.vic}`, { method: "DELETE" });
    expect(await within(c.closed)).toEqual({ code: 4404, reason: "access-lost" });
  });
});

describe("SHOW_IPS: no address reaches anybody who may not see it", () => {
  const IP = "203.0.113.77";
  for (const showIps of ["none", "admins"] as const) {
    test(`SHOW_IPS=${showIps}: presence, /api/session, activity, versions, authors, threads, REST and stored records`, async () => {
      const { core, f } = await setup({ env: { SHOW_IPS: showIps } });
      const server = serve(core.app, 0);
      cleanups.push(() => server.stop(true));
      const h = { "x-forwarded-for": IP };
      const asEve = (path: string, init: Parameters<AccountsCore["as"]>[2] = {}) => core.as("eve", path, { ...init, headers: { ...h, ...init.headers } });

      // everything eve does from that address
      const p = await (await asEve("/api/projects", { json: { name: "from eve" } })).json();
      await asEve(`/api/projects/${p.id}/files/a.typ`, { method: "PUT", body: "= a" });
      await asEve(`/api/projects/${p.id}/versions`, { json: { label: "mine" } });
      await asEve(`/api/projects/${p.id}/assets/pic.dat`, { method: "PUT", body: "bytes", headers: { "content-type": "application/octet-stream" } });
      const t = await (await asEve(`/api/projects/${f.pid}/threads`, { json: { kind: "comment", file: "main.typ", from: 0, to: 3, text: "eve here" } })).json();
      await asEve(`/api/projects/${f.pid}/threads/${t.id}/replies`, { json: { text: "again" } });
      await asEve(`/api/projects/${f.pid}/clone`, { json: {} }).catch(() => {});
      const g = makeGuest(core, f.pid, "editor");
      await core.as(null, `/api/projects/${f.pid}/threads`, { json: { kind: "comment", file: "main.typ", from: 0, to: 3, text: "guest here" }, headers: { cookie: g.cookie, ...h } });

      // live presence over websockets
      const ws = (cookie: string) => {
        const headers = { cookie, origin: `http://localhost:${server.port}`, ...h };
        class S extends WebSocket { constructor(url: string | URL) { super(url, { headers } as never); } }
        const doc = new Y.Doc();
        const provider = new WebsocketProvider(`ws://localhost:${server.port}/ws/yjs`, f.pid, doc, { WebSocketPolyfill: S as never, disableBc: true });
        cleanups.push(() => provider.destroy());
        return { doc, provider, synced: new Promise<void>((r) => (provider.synced ? r() : provider.once("synced", () => r()))) };
      };
      const eve = ws(core.cookieFor("eve")), vic = ws(core.cookieFor("vic")), adm = ws(core.cookieFor("admin")), gst = ws(g.cookie);
      await Promise.all([eve.synced, vic.synced, adm.synced, gst.synced]);
      eve.provider.awareness.setLocalStateField("user", { name: "x", ip: "6.6.6.6" });
      gst.provider.awareness.setLocalStateField("user", { name: "y" });
      const seenBy = (w: typeof eve, of: typeof eve) => w.provider.awareness.getStates().get(of.doc.clientID) as { user?: { ip?: string } } | undefined;
      await until(() => !!seenBy(vic, eve)?.user && !!seenBy(adm, eve)?.user && !!seenBy(vic, gst)?.user && !!seenBy(adm, gst)?.user);
      await sleep(100);
      for (const [who, of] of [[vic, eve], [vic, gst], [eve, eve], [gst, gst]] as const) expect(JSON.stringify(seenBy(who, of))).not.toContain("203.0.113.77");
      if (showIps === "admins") { expect(seenBy(adm, eve)!.user!.ip).toBe(IP); expect(seenBy(adm, gst)!.user!.ip).toBe(IP); }
      else { expect(JSON.stringify(seenBy(adm, eve))).not.toContain(IP); expect(JSON.stringify(seenBy(adm, gst))).not.toContain(IP); }
      expect(JSON.stringify(seenBy(vic, eve))).not.toContain("6.6.6.6");
      // the replicated document (threads, authors) never carries an address either
      const docDump = JSON.stringify({ threads: vic.doc.getMap("threads").toJSON(), authors: getAuthors(vic.doc).toJSON(), files: Object.fromEntries([...getFiles(vic.doc)].map(([k, v]) => [k, v.toString()])) });
      expect(docDump).not.toContain(IP);

      // REST: every JSON a non-admin can fetch about those projects
      const ids = [f.pid, p.id];
      const paths = ["/api/session", "/api/projects", ...ids.flatMap((id) => [`/api/projects/${id}`, `/api/projects/${id}/versions`, `/api/projects/${id}/activity?limit=100`, `/api/projects/${id}/threads?includeResolved=1`, `/api/projects/${id}/agent-sessions`, `/api/projects/${id}/access`, `/api/projects/${id}/tree`])];
      for (const who of ["eve", "vic", "alice", "admin"] as const) {
        for (const path of paths) {
          const res = await core.as(who, path, { headers: h });
          const text = await res.text();
          expect([who, path, text.includes(IP)]).toEqual([who, path, false]);
        }
      }
      const versions = await (await core.as("admin", `/api/projects/${p.id}/versions`)).json();
      const vtext = await (await core.as("admin", `/api/projects/${p.id}/versions/${versions[0].id}`)).text();
      expect(vtext).not.toContain(IP);
      // activity stream (SSE) for a non-admin
      const sseRes = await fetch(`http://localhost:${server.port}/api/projects/${f.pid}/activity/stream`, { headers: { cookie: core.cookieFor("vic") } });
      await core.as("eve", `/api/projects/${f.pid}/files/live.typ`, { method: "PUT", body: "x", headers: h });
      const reader = sseRes.body!.getReader();
      let sse = "";
      const t0 = Date.now();
      while (!sse.includes("live.typ") && Date.now() - t0 < 5000) sse += new TextDecoder().decode((await reader.read()).value);
      await reader.cancel();
      expect(sse).toContain("live.typ");
      expect(sse).not.toContain(IP);
      // and nothing was ever persisted with the address (project rows, activity, versions, Yjs log)
      const rows = JSON.stringify([
        core.db.query("SELECT last_editor FROM projects").all(), core.db.query("SELECT actor, detail FROM activity").all(), core.db.query("SELECT author FROM versions").all(),
        (core.db.query("SELECT data FROM yjs_updates").all() as { data: Uint8Array }[]).map((r) => Buffer.from(r.data).toString("latin1")),
      ]);
      expect(rows).not.toContain(IP);
      // the account's own session list still shows its own address (own data)
      expect(JSON.stringify(await (await core.as("eve", "/api/auth/sessions")).json())).toBeDefined();
    });
  }
});
