import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import * as authProtocol from "y-protocols/auth";
import * as decoding from "lib0/decoding";
import { AVATAR_ICONS, getFiles, IDENTITY_COLORS, YJS_READ_ONLY_PREFIX } from "@typst-collab/shared";
import { serve } from "../src/core/app";
import { wsTuning } from "../src/auth/ws";
import { makeAccounts, makeGuest, PASSWORD, seedProject, seedUsers, type AccountsCore } from "./auth-helpers";
import { makeCore, sleep, until } from "./helpers";

// CPU-starved CI machines: websocket round trips and argon2 can take seconds, not milliseconds
setDefaultTimeout(30_000);

const cleanups: (() => void)[] = [];
const track = <T extends { cleanup(): void }>(c: T) => (cleanups.push(() => c.cleanup()), c);
afterEach(() => { for (const c of cleanups.splice(0).reverse()) c(); wsTuning.recheckMs = 10_000; wsTuning.messageRecheckMs = 2000; wsTuning.noticeEveryMs = 5000; });

const DAY = 86_400_000;
let ipN = 0;
const freshIp = () => ({ "x-forwarded-for": `10.99.${Math.floor(ipN / 250)}.${ipN++ % 250}` });
const cookieOf = (res: Response) => res.headers.getSetCookie().map((c) => c.split(";")[0]!).find((c) => c.startsWith("tc_session=") || c.startsWith("__Host-tc_session="));
const dump = (c: AccountsCore) => JSON.stringify(["share_links", "invites", "sessions", "audit_log"].map((t) => c.db.query(`SELECT * FROM ${t}`).all()));

async function setup(o: Parameters<typeof makeAccounts>[0] = {}) {
  const core = track(await makeAccounts({ modules: false, ...o }));
  await seedUsers(core);
  const f = await seedProject(core);
  return { core, f };
}
const createLink = async (core: AccountsCore, pid: string, body: Record<string, unknown> = { role: "viewer" }, as = "alice") => {
  const r = await core.as(as, `/api/projects/${pid}/shares`, { json: body });
  return { status: r.status, body: await r.json() };
};
const join = (core: AccountsCore, token: string, body: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
  core.as(null, `/api/shares/${token}/join`, { json: body, headers: { ...freshIp(), ...headers } });

describe("share links (owner side)", () => {
  test("create returns the token once; stored hashed; list never shows it; fields and presets", async () => {
    let now = 1_800_000_000_000;
    const { core, f } = await setup({ now: () => now });
    const { status, body } = await createLink(core, f.pid, { role: "commenter", label: "  For reviewers ", allowClone: true, expires: "1d", maxUses: 5 });
    expect(status).toBe(201);
    expect(body.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(body.url).toBe(`http://localhost/s/${body.token}`);
    expect(body.link).toMatchObject({ role: "commenter", label: "For reviewers", requireAccount: false, allowClone: true, expiresAt: now + DAY, maxUses: 5, useCount: 0, lastUsedAt: null, status: "active", activeGuests: 0, createdBy: { displayName: "alice" } });
    expect(dump(core)).not.toContain(body.token);
    const list = await (await core.as("alice", `/api/projects/${f.pid}/shares`)).json();
    expect(JSON.stringify(list)).not.toContain(body.token);
    expect(list.find((l: { id: string }) => l.id === body.link.id)).toBeTruthy();
    // default expiry is 7 days; "never" and absolute times work; past/too-far times are refused
    expect((await createLink(core, f.pid, { role: "viewer" })).body.link.expiresAt).toBe(now + 7 * DAY);
    expect((await createLink(core, f.pid, { role: "viewer", expires: "never" })).body.link.expiresAt).toBeNull();
    expect((await createLink(core, f.pid, { role: "viewer", expiresAt: now + 3600_000 })).body.link.expiresAt).toBe(now + 3600_000);
    expect((await createLink(core, f.pid, { role: "viewer", expiresAt: now - 1 })).status).toBe(400);
    expect((await createLink(core, f.pid, { role: "owner" })).status).toBe(400);
    // only the owner or an admin manages links
    for (const who of ["eve", "carl", "vic", "oscar"]) expect((await createLink(core, f.pid, { role: "viewer" }, who)).status).toBe(who === "oscar" ? 404 : 403);
    expect((await createLink(core, f.pid, { role: "viewer" }, "admin")).status).toBe(201);
    expect(core.auth.audit.list({ kind: "share_create", limit: 50 }).length).toBeGreaterThan(0);
  });

  test("MAX_LINKS_PER_PROJECT and guest_edit_links are enforced", async () => {
    const { core, f } = await setup({ env: { MAX_LINKS_PER_PROJECT: "3", ALLOW_GUEST_EDIT_LINKS: "false" } });
    const second = await seedProject(core, "other");
    // the fixture already has one link
    expect((await createLink(core, f.pid, { role: "viewer" })).status).toBe(201);
    expect((await createLink(core, f.pid, { role: "viewer" })).status).toBe(201);
    const over = await createLink(core, f.pid, { role: "viewer" });
    expect([over.status, over.body.error.code]).toEqual([409, "too_many_links"]);
    expect((await createLink(core, second.pid, { role: "viewer" })).status).toBe(201); // per project
    // revoked / expired links do not count
    await core.as("alice", `/api/projects/${f.pid}/shares/${f.lid}`, { method: "PATCH", json: { revoked: true } });
    expect((await createLink(core, f.pid, { role: "viewer" })).status).toBe(201);
    // edit links for guests are disabled by the env default; an account-only edit link is fine
    const edit = await createLink(core, second.pid, { role: "editor" });
    expect([edit.status, edit.body.error.code]).toEqual([403, "guest_edit_disabled"]);
    expect((await createLink(core, second.pid, { role: "editor", requireAccount: true })).status).toBe(201);
    // the admin setting flips it at runtime
    expect((await core.as("admin", "/api/admin/settings", { method: "PATCH", json: { guestEditLinks: true } })).status).toBe(200);
    const third = await seedProject(core, "third");
    expect((await createLink(core, third.pid, { role: "editor" })).status).toBe(201);
  });

  test("patch, revoke, delete; a link of another project is a 404 (IDOR)", async () => {
    const { core, f } = await setup();
    const other = await seedProject(core, "other");
    const link = (await createLink(core, f.pid, { role: "viewer" })).body;
    const patch = await core.as("alice", `/api/projects/${f.pid}/shares/${link.link.id}`, { method: "PATCH", json: { label: "x", role: "commenter", allowClone: true, maxUses: 2, expires: "30d" } });
    expect(await patch.json()).toMatchObject({ label: "x", role: "commenter", allowClone: true, maxUses: 2 });
    // another project's link id under my project id, and a foreign owner
    for (const method of ["PATCH", "DELETE"]) {
      const r = await core.as("alice", `/api/projects/${f.pid}/shares/${other.lid}`, { method, ...(method === "PATCH" ? { json: { revoked: true } } : {}) });
      expect([method, r.status]).toEqual([method, 404]);
    }
    expect((await core.as("alice", `/api/projects/${other.pid}/shares/${link.link.id}`, { method: "DELETE" })).status).toBe(404); // not mine at all
    expect((await core.store.getProject(f.pid))).toBeTruthy();
    const revoked = await (await core.as("alice", `/api/projects/${f.pid}/shares/${link.link.id}`, { method: "PATCH", json: { revoked: true } })).json();
    expect(revoked).toMatchObject({ status: "revoked" });
    expect((await core.as("alice", `/api/projects/${f.pid}/shares/${link.link.id}`, { method: "PATCH", json: { label: "again" } })).status).toBe(409);
    expect((await core.as("alice", `/api/projects/${f.pid}/shares/${link.link.id}`, { method: "DELETE" })).status).toBe(200);
    expect(core.auth.shares.byId(link.link.id)).toBeNull();
    const kinds = core.auth.audit.list({ limit: 100 }).map((e) => e.kind);
    expect(kinds).toEqual(expect.arrayContaining(["share_create", "share_update", "share_revoke", "share_delete"]));
  });
});

describe("resolving links and guest sessions", () => {
  test("resolve: project summary and requirements; unknown, expired, revoked and exhausted links; rate limit 30/min per IP", async () => {
    let now = 1_800_000_000_000;
    const { core, f } = await setup({ now: () => now });
    const resolve = (token: string, headers: Record<string, string> = freshIp()) => core.as(null, "/api/shares/resolve", { json: { token }, headers });
    const l = (await createLink(core, f.pid, { role: "commenter", requireAccount: true, allowClone: true, label: "Reviewers", expires: "1h" })).body;
    const ok = await resolve(l.token);
    expect(await ok.json()).toEqual({
      project: { id: f.pid, name: "Fixture", mainFile: "main.typ", fileCount: expect.any(Number), updatedAt: expect.any(Number) },
      role: "commenter", requireAccount: true, allowClone: true, label: "Reviewers", signedIn: false, alreadyHasAccess: false,
    });
    const asEve = await (await core.as("eve", "/api/shares/resolve", { json: { token: l.token }, headers: freshIp() })).json();
    expect(asEve).toMatchObject({ signedIn: true, alreadyHasAccess: true }); // eve is an editor already
    expect((await resolve("nope")).status).toBe(404);
    expect((await resolve("x".repeat(43))).status).toBe(404);
    // revoked
    const rv = (await createLink(core, f.pid, { role: "viewer" })).body;
    await core.as("alice", `/api/projects/${f.pid}/shares/${rv.link.id}`, { method: "PATCH", json: { revoked: true } });
    const revoked = await resolve(rv.token);
    expect([revoked.status, (await revoked.json()).error.details.reason]).toEqual([410, "revoked"]);
    // exhausted
    const once = (await createLink(core, f.pid, { role: "viewer", maxUses: 1 })).body;
    expect((await join(core, once.token)).status).toBe(200);
    const used = await join(core, once.token);
    expect([used.status, (await used.json()).error.details.reason]).toEqual([410, "exhausted"]);
    // expired (the clock moves)
    now += 2 * 3600_000;
    const expired = await resolve(l.token);
    expect([expired.status, (await expired.json()).error.details.reason]).toEqual([410, "expired"]);
    // rate limit per IP: 30 per minute, then 429 with Retry-After; another IP is unaffected; the window slides
    const ip = { "x-forwarded-for": "198.51.100.200" };
    for (let i = 0; i < 30; i++) expect((await resolve("nope", ip)).status).toBe(404);
    const limited = await resolve("nope", ip);
    expect([limited.status, (await limited.json()).error.code]).toEqual([429, "rate_limited"]);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await resolve("nope", { "x-forwarded-for": "198.51.100.201" })).status).toBe(404);
    now += 61_000;
    expect((await resolve("nope", ip)).status).toBe(404);
  });

  test("guest join: cookie, /auth/me, exactly the link's role, nothing else", async () => {
    const { core, f } = await setup();
    const other = await seedProject(core, "other project");
    const probe = (await createLink(core, f.pid, { role: "viewer" })).body;
    for (const displayName of ["Gina\u0007 Guest", "x".repeat(33), "tab\tname"]) expect([displayName, (await join(core, probe.token, { displayName })).status]).toEqual([displayName, 400]);
    expect(core.auth.shares.byId(probe.link.id)!.use_count).toBe(0); // refused names do not use up the link
    for (const role of ["viewer", "commenter", "editor"] as const) {
      const link = (await createLink(core, f.pid, { role, allowClone: role === "viewer" })).body;
      const res = await join(core, link.token, { displayName: "  Gina Guest " });
      expect(res.status).toBe(200);
      const raw = res.headers.getSetCookie()[0]!;
      expect(raw).toMatch(/^tc_session=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=60\d{4}/); // 7 days
      const joined = await res.json();
      expect(joined).toMatchObject({ ok: true, kind: "guest", projectId: f.pid, role, linkId: link.link.id, name: "Gina Guest", authorId: `g:${link.link.id}:Gina Guest` });
      const cookie = cookieOf(res)!;
      const as = (path: string, init: Parameters<AccountsCore["as"]>[2] = {}) => core.as(null, path, { ...init, headers: { cookie, ...init.headers } });
      expect(await (await as("/api/auth/me")).json()).toMatchObject({ kind: "guest", project: { id: f.pid, name: "Fixture" }, role, linkId: link.link.id, name: "Gina Guest", icon: joined.icon, color: joined.color, allowClone: role === "viewer" });
      // reads: yes
      expect((await as(`/api/projects/${f.pid}/tree`)).status).toBe(200);
      expect((await as(`/api/projects/${f.pid}`)).status).toBe(200);
      expect((await as("/api/fonts/default")).status).toBe(200);
      // writes and comments by role
      const write = await as(`/api/projects/${f.pid}/files/guest.typ`, { method: "PUT", body: "= hi" });
      expect(write.status).toBe(role === "editor" ? 200 : 403);
      const thread = await as(`/api/projects/${f.pid}/threads`, { json: { kind: "comment", file: "main.typ", from: 0, to: 3, text: "guest note" } });
      expect(thread.status).toBe(role === "viewer" ? 403 : 201);
      if (thread.status === 201) {
        const t = await thread.json();
        expect(t.author).toMatchObject({ name: "Gina Guest", guest: true, authorId: `g:${link.link.id}:Gina Guest` });
        expect(t.author.userId).toBeUndefined();
        expect((await as(`/api/projects/${f.pid}/threads/${t.id}/resolve`, { json: { resolved: true } })).status).toBe(200); // her own thread
        expect((await as(`/api/projects/${f.pid}/threads/${f.tid}/resolve`, { json: { resolved: true } })).status).toBe(role === "editor" ? 200 : 403); // alice's thread
      }
      // never: management, other projects, project list, account endpoints, MCP
      for (const [path, init] of [
        [`/api/projects/${f.pid}/members`, {}], [`/api/projects/${f.pid}/shares`, {}], [`/api/projects/${f.pid}/shares`, { json: { role: "viewer" } }],
        [`/api/projects/${f.pid}/transfer`, { json: { username: "eve" } }], [`/api/projects/${f.pid}`, { method: "DELETE" }], [`/api/projects/${f.pid}`, { method: "PATCH", json: { name: "x" } }],
        ["/api/projects", {}], ["/api/projects", { json: { name: "mine" } }], ["/api/templates", {}], ["/api/auth/sessions", {}], ["/api/admin/users", {}], ["/api/users/lookup?q=a", {}],
      ] as [string, Parameters<AccountsCore["as"]>[2]][]) {
        const r = await as(path, init);
        expect([role, path, r.status], `${role} ${path}`).toEqual([role, path, 403]);
      }
      for (const path of [`/api/projects/${other.pid}`, `/api/projects/${other.pid}/tree`, `/api/projects/${other.pid}/blobs/${other.hash}`]) expect((await as(path)).status).toBe(404); // IDOR: a link of project A
      expect((await as(`/api/projects/${f.pid}/blobs/${other.hash}`)).status).toBe(404);
      expect((await as(`/api/projects/${f.pid}/clone`, { json: {} })).status).toBe(403);
      // guests cannot touch the other project's threads either
      expect((await as(`/api/projects/${f.pid}/threads/${other.tid}/replies`, { json: { text: "x" } })).status).toBe(role === "viewer" ? 403 : 404);
      // logout ends the guest session
      expect((await as("/api/auth/logout", { method: "POST" })).status).toBe(200);
      expect((await as("/api/auth/me")).status).toBe(401);
      await core.store.remove(f.pid, "guest.typ").catch(() => {});
    }
  });

  test("rejoining the same link keeps the session; another link replaces it; max uses count joins, not rejoins", async () => {
    const { core, f } = await setup();
    const a = (await createLink(core, f.pid, { role: "viewer", maxUses: 2 })).body;
    const b = (await createLink(core, f.pid, { role: "commenter" })).body;
    const first = await join(core, a.token, { displayName: "Gina" });
    const cookie = cookieOf(first)!;
    const again = await join(core, a.token, {}, { cookie });
    expect(again.headers.getSetCookie()).toEqual([]); // no new session
    expect((await again.json()).name).toBe("Gina");
    expect(core.auth.shares.byId(a.link.id)!.use_count).toBe(1);
    const switched = await join(core, b.token, { displayName: "Gina" }, { cookie });
    expect(cookieOf(switched)).toBeTruthy();
    expect((await core.as(null, "/api/auth/me", { headers: { cookie } })).status).toBe(401); // old guest session is gone
    expect(core.db.query("SELECT COUNT(*) AS n FROM sessions WHERE guest_link_id = ?").get(a.link.id)).toEqual({ n: 0 });
  });

  test("random name, icon and colour are persisted in the guest session; 7 days idle expiry; sliding", async () => {
    let now = 1_800_000_000_000;
    const { core, f } = await setup({ now: () => now });
    const link = (await createLink(core, f.pid, { role: "viewer", expires: "never" })).body;
    const res = await join(core, link.token);
    const joined = await res.json();
    expect(joined.name.length).toBeGreaterThan(2);
    const cookie = cookieOf(res)!;
    const me1 = await (await core.as(null, "/api/auth/me", { headers: { cookie } })).json();
    expect([me1.name, me1.icon, me1.color]).toEqual([joined.name, joined.icon, joined.color]);
    now += 6 * DAY;
    expect((await core.as(null, "/api/auth/me", { headers: { cookie } })).status).toBe(200); // slides the idle window
    now += 6 * DAY;
    expect((await core.as(null, "/api/auth/me", { headers: { cookie } })).status).toBe(200);
    now += 8 * DAY;
    expect((await core.as(null, "/api/auth/me", { headers: { cookie } })).status).toBe(401);
  });

  test("require_account refuses guests; accounts get a membership (never downgraded), clone permission follows the link", async () => {
    const { core, f } = await setup();
    const need = (await createLink(core, f.pid, { role: "commenter", requireAccount: true, allowClone: true })).body;
    const refused = await join(core, need.token);
    expect([refused.status, (await refused.json()).error.code]).toEqual([403, "account_required"]);
    const asOscar = await core.as("oscar", `/api/shares/${need.token}/join`, { json: {}, headers: freshIp() });
    expect(await asOscar.json()).toMatchObject({ ok: true, kind: "user", projectId: f.pid, role: "commenter" });
    expect(core.auth.access.memberRole(f.pid, core.ids.oscar!)).toBe("commenter");
    expect(core.auth.access.memberAllowClone(f.pid, core.ids.oscar!)).toBe(true);
    expect((await core.as("oscar", `/api/projects/${f.pid}`)).status).toBe(200);
    expect(core.auth.shares.byId(need.link.id)!.use_count).toBe(1);
    // a stronger existing role is never reduced; the owner stays owner
    const viewerLink = (await createLink(core, f.pid, { role: "viewer" })).body;
    await core.as("eve", `/api/shares/${viewerLink.token}/join`, { json: {}, headers: freshIp() });
    await core.as("alice", `/api/shares/${viewerLink.token}/join`, { json: {}, headers: freshIp() });
    expect(core.auth.access.memberRole(f.pid, core.ids.eve!)).toBe("editor");
    expect(core.auth.access.ownerOf(f.pid)).toBe(core.ids.alice!);
    expect(core.auth.access.memberRole(f.pid, core.ids.alice!)).toBeNull();
    // upgrade through a stronger link
    const editLink = (await createLink(core, f.pid, { role: "editor", requireAccount: true })).body;
    await core.as("vic", `/api/shares/${editLink.token}/join`, { json: {}, headers: freshIp() });
    expect(core.auth.access.memberRole(f.pid, core.ids.vic!)).toBe("editor");
    // a guest who then signs in (the login replaces the cookie) can use the grant
    const gres = await join(core, viewerLink.token);
    expect(gres.status).toBe(200);
  });

  test("guest_edit_links off caps existing editor guests at commenting; guest_export off closes exports for guests only", async () => {
    const { core, f } = await setup();
    const link = (await createLink(core, f.pid, { role: "editor" })).body;
    const cookie = cookieOf(await join(core, link.token))!;
    const put = () => core.as(null, `/api/projects/${f.pid}/files/g.typ`, { method: "PUT", body: "x", headers: { cookie } });
    expect((await put()).status).toBe(200);
    expect((await core.as(null, `/api/projects/${f.pid}/export.zip`, { headers: { cookie } })).status).toBe(200);
    await core.as("admin", "/api/admin/settings", { method: "PATCH", json: { guestEditLinks: false, guestExport: false } });
    expect((await put()).status).toBe(403);
    const exp = await core.as(null, `/api/projects/${f.pid}/export.zip`, { headers: { cookie } });
    expect([exp.status, (await exp.json()).error.code]).toEqual([403, "guest_export_disabled"]);
    expect((await core.as(null, `/api/projects/${f.pid}/tree`, { headers: { cookie } })).status).toBe(200);
    expect((await core.as("vic", `/api/projects/${f.pid}/export.zip`)).status).toBe(200); // accounts keep exporting
    expect((await createLink(core, f.pid, { role: "editor" })).status).toBe(403);
    const again = await join(core, (await createLink(core, f.pid, { role: "commenter" })).body.token);
    expect(again.status).toBe(200);
    expect(await (await core.as(null, "/api/auth/config")).json()).toMatchObject({ guestEditLinks: false, guestExport: false });
  });
});

describe("revoking a link", () => {
  test("ends its guest sessions at once and closes their open websockets (4401); other links' guests are untouched", async () => {
    const { core, f } = await setup({ modules: false });
    wsTuning.recheckMs = 2_000_000_000; // only the immediate notification can close the sockets
    const server = serve(core.app, 0);
    cleanups.push(() => server.stop(true));
    const a = makeGuest(core, f.pid, "editor", { name: "Ann", link: { label: "A" } });
    const b = makeGuest(core, f.pid, "viewer", { name: "Bob", link: { label: "B" } });
    const open = (cookie: string) => {
      const ws = new WebSocket(`ws://localhost:${server.port}/ws/yjs/${f.pid}`, { headers: { cookie, origin: `http://localhost:${server.port}` } } as never);
      const closed = new Promise<number>((r) => ws.addEventListener("close", (e) => r(e.code)));
      const opened = new Promise<void>((r) => ws.addEventListener("open", () => r()));
      cleanups.push(() => ws.close());
      return { ws, closed, opened };
    };
    const wa = open(a.cookie), wb = open(b.cookie);
    await Promise.all([wa.opened, wb.opened]);
    // an SSE stream of the guest ends too
    const sse = await fetch(`http://localhost:${server.port}/api/projects/${f.pid}/activity/stream`, { headers: { cookie: a.cookie } });
    expect(sse.status).toBe(200);
    const reader = sse.body!.getReader();
    const sseDone = (async () => { for (;;) { const r = await reader.read().catch(() => ({ done: true })); if (r.done) return true; } })();
    await sleep(100);
    const res = await core.as("alice", `/api/projects/${f.pid}/shares/${a.linkId}`, { method: "PATCH", json: { revoked: true } });
    expect(res.status).toBe(200);
    expect(await Promise.race([wa.closed, sleep(10_000).then(() => -1)])).toBe(4401);
    expect(await Promise.race([sseDone, sleep(10_000).then(() => false)])).toBe(true);
    expect(core.db.query("SELECT COUNT(*) AS n FROM sessions WHERE guest_link_id = ?").get(a.linkId)).toEqual({ n: 0 });
    expect((await core.as(null, "/api/auth/me", { headers: { cookie: a.cookie } })).status).toBe(401);
    expect((await core.as(null, "/api/auth/me", { headers: { cookie: b.cookie } })).status).toBe(200);
    expect(await Promise.race([wb.closed, sleep(300).then(() => "open")])).toBe("open");
    // deleting a link does the same
    await core.as("alice", `/api/projects/${f.pid}/shares/${b.linkId}`, { method: "DELETE" });
    expect(await Promise.race([wb.closed, sleep(10_000).then(() => -1)])).toBe(4401);
  });

  test("an expired link ends its guests on their next request", async () => {
    let now = 1_800_000_000_000;
    const { core, f } = await setup({ now: () => now });
    const link = (await createLink(core, f.pid, { role: "viewer", expires: "1h" })).body;
    const cookie = cookieOf(await join(core, link.token))!;
    expect((await core.as(null, `/api/projects/${f.pid}`, { headers: { cookie } })).status).toBe(200);
    now += 2 * 3600_000;
    expect((await core.as(null, `/api/projects/${f.pid}`, { headers: { cookie } })).status).toBe(401);
  });
});

describe("guests in the live document", () => {
  async function ws() {
    const { core, f } = await setup();
    const server = serve(core.app, 0);
    cleanups.push(() => server.stop(true));
    const client = (cookie: string, extra: Record<string, string> = {}) => {
      const headers = { cookie, origin: `http://localhost:${server.port}`, "x-forwarded-for": "203.0.113.50", ...extra };
      class S extends WebSocket { constructor(url: string | URL) { super(url, { headers } as never); } }
      const doc = new Y.Doc();
      const provider = new WebsocketProvider(`ws://localhost:${server.port}/ws/yjs`, f.pid, doc, { WebSocketPolyfill: S as never, disableBc: true });
      const denied: string[] = [];
      provider.messageHandlers[2] = (_e: unknown, dec: decoding.Decoder, p: WebsocketProvider) => { authProtocol.readAuthMessage(dec, p.doc, (_d: Y.Doc, reason: string) => denied.push(reason)); };
      cleanups.push(() => provider.destroy());
      return { doc, provider, denied, synced: new Promise<void>((r) => (provider.synced ? r() : provider.once("synced", () => r()))) };
    };
    return { core, f, client };
  }

  test("a guest editor and a signed-in editor see each other's edits; a guest viewer's writes are dropped; awareness is stamped", async () => {
    const { core, f, client } = await ws();
    const editor = makeGuest(core, f.pid, "editor", { name: "Edda Guest" });
    const viewer = makeGuest(core, f.pid, "viewer", { name: "Vera Guest" });
    const eve = client(core.cookieFor("eve"));
    const ge = client(editor.cookie);
    const gv = client(viewer.cookie);
    await Promise.all([eve.synced, ge.synced, gv.synced]);
    expect(gv.denied).toContain(`${YJS_READ_ONLY_PREFIX}viewer`);
    expect(ge.denied).toEqual([]);

    getFiles(ge.doc).get("main.typ")!.insert(0, "// from the guest\n");
    await until(() => getFiles(eve.doc).get("main.typ")!.toString().startsWith("// from the guest"));
    getFiles(eve.doc).get("main.typ")!.insert(0, "// from eve\n");
    await until(() => getFiles(ge.doc).get("main.typ")!.toString().startsWith("// from eve"));
    await until(() => getFiles(gv.doc).get("main.typ")!.toString().startsWith("// from eve")); // viewers read live

    const before = await core.store.readText(f.pid, "main.typ");
    gv.denied.length = 0;
    wsTuning.noticeEveryMs = 0;
    getFiles(gv.doc).get("main.typ")!.insert(0, "// VIEWER WRITE\n");
    await until(() => gv.denied.length > 0);
    await sleep(200);
    expect(await core.store.readText(f.pid, "main.typ")).toBe(before);
    expect(getFiles(eve.doc).get("main.typ")!.toString()).not.toContain("VIEWER WRITE");

    // identity: forged fields are replaced by what the server knows; a guest has no userId; ip is the real one
    ge.provider.awareness.setLocalStateField("user", { name: "alice", icon: "robot", color: "#000000", userId: core.ids.alice, authorId: `u:${core.ids.alice}`, kind: "agent", guest: false, ip: "6.6.6.6" });
    ge.provider.awareness.setLocalStateField("file", "main.typ");
    const seen = () => eve.provider.awareness.getStates().get(ge.doc.clientID) as { user?: Record<string, unknown>; file?: string } | undefined;
    await until(() => seen()?.file === "main.typ");
    const u = seen()!.user!;
    expect(u).toMatchObject({ name: "Edda Guest", icon: "fox", color: "#123456", kind: "human", guest: true, authorId: editor.authorId, ip: "203.0.113.50" });
    expect(u).not.toHaveProperty("userId");
    // signed-in editors are stamped with u:<id>
    eve.provider.awareness.setLocalStateField("user", { name: "x" });
    await until(() => (ge.provider.awareness.getStates().get(eve.doc.clientID) as { user?: Record<string, unknown> } | undefined)?.user?.authorId === `u:${core.ids.eve}`);
    // activity attributes the guest
    const events = await core.store.listActivity(f.pid, { limit: 50 });
    expect(JSON.stringify(events)).toContain("Edda Guest");
  });

  test("guest sockets for the wrong project or a revoked link are closed with 4404 / 4401", async () => {
    const { core, f, client } = await ws();
    const other = await seedProject(core, "o");
    const g = makeGuest(core, f.pid, "editor");
    const server = serve(core.app, 0);
    cleanups.push(() => server.stop(true));
    const raw = (path: string, cookie: string) => {
      const sock = new WebSocket(`ws://localhost:${server.port}${path}`, { headers: { cookie, origin: `http://localhost:${server.port}` } } as never);
      cleanups.push(() => sock.close());
      return new Promise<number>((r) => sock.addEventListener("close", (e) => r(e.code)));
    };
    expect(await Promise.race([raw(`/ws/yjs/${other.pid}`, g.cookie), sleep(5000).then(() => -1)])).toBe(4404);
    core.auth.shares.update(g.linkId, { revoked: true });
    expect(await Promise.race([raw(`/ws/yjs/${f.pid}`, g.cookie), sleep(5000).then(() => -1)])).toBe(4401);
    void client;
  });
});

describe("hardening round (review)", () => {
  test("max_uses is atomic: five simultaneous joins of a one-use link yield one guest", async () => {
    const { core, f } = await setup();
    const link = (await createLink(core, f.pid, { role: "viewer", maxUses: 1 })).body;
    const results = await Promise.all(Array.from({ length: 5 }, () => join(core, link.token)));
    expect(results.map((r) => r.status).sort()).toEqual([200, 410, 410, 410, 410]);
    expect(core.auth.shares.byId(link.link.id)!.use_count).toBe(1);
    expect(core.db.query("SELECT COUNT(*) AS n FROM sessions WHERE guest_link_id = ?").get(link.link.id)).toEqual({ n: 1 });
  });

  test("expired / revoked links' guest sessions are pruned and not counted as active", async () => {
    const { core, f } = await setup();
    const g = makeGuest(core, f.pid, "viewer", { link: { expiresAt: Date.now() + 3600_000 } });
    expect((await (await core.as("alice", `/api/projects/${f.pid}/shares`)).json()).find((l: { id: string }) => l.id === g.linkId).activeGuests).toBe(1);
    core.db.query("UPDATE share_links SET expires_at = 1 WHERE id = ?").run(g.linkId);
    const listed = (await (await core.as("alice", `/api/projects/${f.pid}/shares`)).json()).find((l: { id: string }) => l.id === g.linkId);
    expect([listed.status, listed.activeGuests]).toEqual(["expired", 0]);
    core.auth.sessions.prune();
    expect(core.db.query("SELECT COUNT(*) AS n FROM sessions WHERE guest_link_id = ?").get(g.linkId)).toEqual({ n: 0 });
    const live = makeGuest(core, f.pid, "viewer");
    core.auth.sessions.prune();
    expect(core.db.query("SELECT COUNT(*) AS n FROM sessions WHERE guest_link_id = ?").get(live.linkId)).toEqual({ n: 1 }); // live links keep theirs
  });

  test("an invite is only as good as its creator's rights at redeem time", async () => {
    const { core, f } = await setup({ env: { REGISTRATION: "invite", USERS_CAN_INVITE: "true" } });
    const reg = (token: string, username: string) => core.as(null, `/api/invites/${token}/register`, { json: { username, password: PASSWORD }, headers: freshIp() });
    const mk = async (as: string, body: Record<string, unknown> = {}) => (await (await core.as(as, "/api/admin/invites", { json: body })).json()).token as string;
    const info = async (token: string) => (await core.as(null, `/api/invites/${token}`, { headers: freshIp() })).json();

    // admin invite, creator demoted
    const second = await core.addUser("boss", { role: "admin" });
    const adminInvite = await mk("boss", { kind: "admin" });
    expect((await info(adminInvite)).valid).toBe(true);
    core.auth.users.setRole(second, "user");
    expect(await info(adminInvite)).toEqual({ valid: false, reason: "unavailable" });
    const refused = await reg(adminInvite, "sneaky.admin");
    expect([refused.status, (await refused.json()).error.details.reason]).toEqual([410, "unavailable"]);
    expect(core.auth.users.byUsername("sneaky.admin")).toBeNull();
    // the invite was not consumed by the refusal
    expect(core.auth.invites.byToken(adminInvite)!.used_at).toBeNull();

    // project invite: creator lost ownership of the project
    const projInvite = await mk("alice", { projectId: f.pid, projectRole: "editor" });
    expect((await info(projInvite)).valid).toBe(true);
    await core.as("alice", `/api/projects/${f.pid}/transfer`, { json: { username: "eve" } });
    expect(await info(projInvite)).toEqual({ valid: false, reason: "unavailable" });
    expect((await reg(projInvite, "late.joiner")).status).toBe(410);

    // disabled creator / users_can_invite switched off
    const byEve = await mk("eve");
    core.auth.users.setDisabled(core.ids.eve!, true);
    expect((await info(byEve)).valid).toBe(false);
    core.auth.users.setDisabled(core.ids.eve!, false);
    expect((await info(byEve)).valid).toBe(true);
    await core.as("admin", "/api/admin/settings", { method: "PATCH", json: { usersCanInvite: false } });
    expect((await info(byEve)).valid).toBe(false);
    const byAdmin = await mk("admin");
    expect((await reg(byAdmin, "regular.person")).status).toBe(201); // admins' invites are unaffected
  });

  test("link role changes apply to open sockets at once (editor guest becomes read-only)", async () => {
    const { core, f } = await setup();
    const server = serve(core.app, 0);
    cleanups.push(() => server.stop(true));
    wsTuning.recheckMs = 2_000_000_000;
    wsTuning.messageRecheckMs = 2_000_000_000;
    wsTuning.noticeEveryMs = 0;
    const link = (await createLink(core, f.pid, { role: "editor" })).body;
    const cookie = cookieOf(await join(core, link.token))!;
    const headers = { cookie, origin: `http://localhost:${server.port}` };
    class S extends WebSocket { constructor(url: string | URL) { super(url, { headers } as never); } }
    const doc = new Y.Doc();
    const provider = new WebsocketProvider(`ws://localhost:${server.port}/ws/yjs`, f.pid, doc, { WebSocketPolyfill: S as never, disableBc: true });
    const denied: string[] = [];
    provider.messageHandlers[2] = (_e: unknown, dec: decoding.Decoder, p: WebsocketProvider) => { authProtocol.readAuthMessage(dec, p.doc, (_d: Y.Doc, reason: string) => denied.push(reason)); };
    cleanups.push(() => provider.destroy());
    await new Promise<void>((r) => (provider.synced ? r() : provider.once("synced", () => r())));
    getFiles(doc).get("main.typ")!.insert(0, "// as editor\n");
    await until(async () => ((await core.store.readText(f.pid, "main.typ")) ?? "").startsWith("// as editor"));
    expect(denied).toEqual([]);
    expect((await core.as("alice", `/api/projects/${f.pid}/shares/${link.link.id}`, { method: "PATCH", json: { role: "viewer" } })).status).toBe(200);
    await until(() => denied.includes(`${YJS_READ_ONLY_PREFIX}viewer`));
    getFiles(doc).get("main.typ")!.insert(0, "// as viewer\n");
    await sleep(300);
    expect(((await core.store.readText(f.pid, "main.typ")) ?? "")).not.toContain("as viewer");
  });

  test("tokens never reach the request log", async () => {
    const { redactTokens } = await import("../src/auth/redact");
    const t = "A".repeat(43);
    expect(redactTokens(`/api/shares/${t}/join`)).toBe("/api/shares/:token/join");
    expect(redactTokens(`/api/invites/${t}`)).toBe("/api/invites/:token");
    expect(redactTokens(`/api/invites/${t}/register`)).toBe("/api/invites/:token/register");
    expect(redactTokens(`/s/${t}`)).toBe("/s/:token");
    expect(redactTokens(`/invite/${t}`)).toBe("/invite/:token");
    expect(redactTokens("/api/projects/abc/shares/xyz")).toBe("/api/projects/abc/shares/xyz");
    expect(redactTokens("/api/shares/resolve")).toBe("/api/shares/resolve");
    // end to end: capture what the logger prints for real requests
    const { core, f } = await setup();
    const link = (await createLink(core, f.pid, { role: "viewer" })).body;
    const inv = core.auth.invites.create({ kind: "user", createdBy: core.ids.admin!, expiresAt: Date.now() + DAY });
    const lines: string[] = [];
    const orig = console.log;
    const silent = process.env.LOG_SILENT;
    delete process.env.LOG_SILENT;
    console.log = (...a: unknown[]) => { lines.push(a.join(" ")); };
    try {
      await join(core, link.token);
      await core.as(null, `/api/invites/${inv.token}`, { headers: freshIp() });
      await core.as(null, `/api/invites/${inv.token}/register`, { json: { username: "x", password: "y" }, headers: freshIp() });
      await core.app.request(`/s/${link.token}`);
    } finally { console.log = orig; if (silent !== undefined) process.env.LOG_SILENT = silent; }
    expect(lines.filter((l) => l.includes('"http"')).length).toBeGreaterThanOrEqual(3);
    expect(lines.join("\n")).not.toContain(link.token);
    expect(lines.join("\n")).not.toContain(inv.token);
  });
});

describe("SHOW_IPS and guests", () => {
  test("a guest's address never reaches other people when SHOW_IPS=none", async () => {
    const { core, f } = await setup({ env: { SHOW_IPS: "none" } });
    const g = makeGuest(core, f.pid, "editor");
    const t = await core.as(null, `/api/projects/${f.pid}/threads`, { json: { kind: "comment", file: "main.typ", from: 0, to: 2, text: "hi" }, headers: { cookie: g.cookie, "x-forwarded-for": "203.0.113.77" } });
    expect(t.status).toBe(201);
    expect(JSON.stringify(await (await core.as("alice", `/api/projects/${f.pid}/threads`)).json())).not.toContain("203.0.113.77");
    expect(core.auth.principalOf(new Request("http://localhost/", { headers: { cookie: g.cookie, "x-forwarded-for": "203.0.113.77" } })).identity).not.toHaveProperty("ip");
  });
});

describe("invites and registration", () => {
  const registerBody = (username: string, extra: Record<string, unknown> = {}) => ({ username, displayName: "New Person", password: PASSWORD, ...extra });
  const invite = async (core: AccountsCore, body: Record<string, unknown> = {}, as = "admin") => {
    const r = await core.as(as, "/api/admin/invites", { json: body });
    return { status: r.status, body: await r.json() };
  };
  const reg = (core: AccountsCore, token: string, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
    core.as(null, `/api/invites/${token}/register`, { json: body, headers: { ...freshIp(), ...headers } });

  test("registration=closed (default): no invites, no registration, nothing redeemable", async () => {
    const { core } = await setup();
    const made = await invite(core);
    expect([made.status, made.body.error.code]).toEqual([409, "registration_closed"]);
    const open = await core.as(null, "/api/auth/register", { json: registerBody("freshman"), headers: freshIp() });
    expect([open.status, (await open.json()).error.code]).toEqual([403, "registration_closed"]);
    // an invite that exists from before the switch is not redeemable either
    const seeded = core.auth.invites.create({ kind: "user", createdBy: core.ids.admin!, expiresAt: Date.now() + DAY });
    expect(await (await core.as(null, `/api/invites/${seeded.token}`, { headers: freshIp() })).json()).toEqual({ valid: false, reason: "closed" });
    expect((await reg(core, seeded.token, registerBody("freshman"))).status).toBe(403);
    expect(await (await core.as(null, "/api/auth/config")).json()).toMatchObject({ registration: "closed", usersCanInvite: false });
  });

  test("registration=invite: create (token once, hashed), look up, register, auto login, project membership, single use", async () => {
    let now = 1_800_000_000_000;
    const { core, f } = await setup({ env: { REGISTRATION: "invite" }, now: () => now });
    const made = await invite(core, { projectId: f.pid, projectRole: "commenter", note: "welcome", expires: "1d" });
    expect(made.status).toBe(201);
    const { token, url, invite: inv } = made.body;
    expect(url).toBe(`http://localhost/invite/${token}`);
    expect(inv).toMatchObject({ kind: "user", note: "welcome", expiresAt: now + DAY, status: "active", project: { id: f.pid, name: "Fixture" }, projectRole: "commenter", createdBy: { displayName: "admin" }, usedBy: null });
    expect(dump(core)).not.toContain(token);
    expect(JSON.stringify(await (await core.as("admin", "/api/admin/invites")).json())).not.toContain(token);

    const info = await (await core.as(null, `/api/invites/${token}`, { headers: freshIp() })).json();
    expect(info).toEqual({ valid: true, kind: "user", inviterName: "admin", project: { id: f.pid, name: "Fixture" }, projectRole: "commenter", note: "welcome", expiresAt: now + DAY });
    expect(await (await core.as(null, `/api/invites/nonexistent`, { headers: freshIp() })).json()).toEqual({ valid: false, reason: "unknown" });

    // username rules and password policy do not consume the invite
    for (const bad of ["ab", "has space", "ünï", "x".repeat(33), "bad/name"]) {
      const r = await reg(core, token, registerBody(bad));
      expect([bad, r.status]).toEqual([bad, 400]);
    }
    const weak = await reg(core, token, registerBody("newbie", { password: "short" }));
    expect([weak.status, (await weak.json()).error.code]).toEqual([400, "weak_password"]);
    expect((await reg(core, token, registerBody("alice"))).status).toBe(409); // taken (case-insensitive too)
    expect((await reg(core, token, registerBody("ALICE"))).status).toBe(409);
    expect(core.auth.invites.byToken(token)!.used_at).toBeNull();

    const ok = await reg(core, token, registerBody("NewBie.01"));
    expect(ok.status).toBe(201);
    const body = await ok.json();
    expect(body).toMatchObject({ user: { username: "newbie.01", displayName: "New Person", role: "user", mustChangePassword: false }, mustChangePassword: false, setupRequired: false, joinedProject: { id: f.pid, role: "commenter" } });
    const cookie = cookieOf(ok)!;
    expect(await (await core.as(null, "/api/auth/me", { headers: { cookie } })).json()).toMatchObject({ user: { username: "newbie.01" } });
    expect(core.auth.access.memberRole(f.pid, body.user.id)).toBe("commenter");
    expect((await core.as(null, `/api/projects/${f.pid}`, { headers: { cookie } })).status).toBe(200);
    expect((await core.as(null, `/api/projects/${f.pid}/files/x.typ`, { method: "PUT", body: "x", headers: { cookie } })).status).toBe(403); // commenter
    expect(await Bun.password.verify(PASSWORD, core.auth.users.byUsername("newbie.01")!.password_hash)).toBe(true);

    // single use
    const reuse = await reg(core, token, registerBody("second.person"));
    expect([reuse.status, (await reuse.json()).error.details.reason]).toEqual([410, "used"]);
    expect(await (await core.as(null, `/api/invites/${token}`, { headers: freshIp() })).json()).toEqual({ valid: false, reason: "used" });
    const listed = (await (await core.as("admin", "/api/admin/invites")).json()).find((i: { id: string }) => i.id === inv.id);
    expect(listed).toMatchObject({ status: "used", usedBy: { username: "newbie.01" } });
    expect(core.auth.audit.list({ limit: 200 }).map((e) => e.kind)).toEqual(expect.arrayContaining(["invite_create", "invite_used", "user_create"]));
  });

  test("expiry, deletion, admin invites, who may invite (users_can_invite), project permission", async () => {
    let now = 1_800_000_000_000;
    const { core, f } = await setup({ env: { REGISTRATION: "invite" }, now: () => now });
    const short = (await invite(core, { expires: "1h" })).body;
    now += 2 * 3600_000;
    const expired = await reg(core, short.token, registerBody("lateguy"));
    expect([expired.status, (await expired.json()).error.details.reason]).toEqual([410, "expired"]);
    const gone = (await invite(core)).body;
    expect((await core.as("admin", `/api/admin/invites/${gone.invite.id}`, { method: "DELETE" })).status).toBe(200);
    expect((await reg(core, gone.token, registerBody("ghost"))).status).toBe(404);
    // admin invite -> admin account
    const adm = (await invite(core, { kind: "admin" })).body;
    const made = await (await reg(core, adm.token, registerBody("second.admin"))).json();
    expect(made.user.role).toBe("admin");
    // users cannot invite until the admin allows it
    expect((await invite(core, {}, "alice")).status).toBe(403);
    await core.as("admin", "/api/admin/settings", { method: "PATCH", json: { usersCanInvite: true } });
    expect(await (await core.as(null, "/api/auth/config")).json()).toMatchObject({ usersCanInvite: true, registration: "invite" });
    const mine = await invite(core, { projectId: f.pid, projectRole: "viewer" }, "alice");
    expect(mine.status).toBe(201);
    expect((await invite(core, { kind: "admin" }, "alice")).status).toBe(403);
    expect((await invite(core, { projectId: f.pid }, "eve")).status).toBe(403); // eve cannot manage alice's project
    expect((await invite(core, {}, "eve")).status).toBe(201);
    const aliceList = await (await core.as("alice", "/api/admin/invites")).json();
    expect(aliceList.map((i: { id: string }) => i.id)).toEqual([mine.body.invite.id]); // only her own
    const eveInvite = (await (await core.as("eve", "/api/admin/invites")).json())[0];
    expect((await core.as("alice", `/api/admin/invites/${eveInvite.id}`, { method: "DELETE" })).status).toBe(404); // not hers
    expect((await core.as("admin", `/api/admin/invites/${eveInvite.id}`, { method: "DELETE" })).status).toBe(200);
    expect((await invite(core, { projectRole: "viewer" })).status).toBe(400);
    expect((await invite(core, { projectId: "nope" })).status).toBe(404);
    expect((await invite(core, { expiresAt: now - 5 })).status).toBe(400);
  });

  test("registration=open: POST /api/auth/register; closed/invite modes refuse it; rate limit 10/hour/IP; a race on one invite yields one account", async () => {
    let now = 1_800_000_000_000;
    const { core } = await setup({ env: { REGISTRATION: "open" }, now: () => now });
    const ip = { "x-forwarded-for": "198.51.100.9" };
    const ok = await core.as(null, "/api/auth/register", { json: registerBody("Open.User"), headers: ip });
    expect(ok.status).toBe(201);
    expect(await (await core.as(null, "/api/auth/me", { headers: { cookie: cookieOf(ok)! } })).json()).toMatchObject({ user: { username: "open.user", role: "user" } });
    expect((await core.as(null, "/api/auth/register", { json: registerBody("open.user"), headers: ip })).status).toBe(409);
    for (let i = 0; i < 8; i++) await core.as(null, "/api/auth/register", { json: registerBody(`user${i}x`), headers: ip });
    const limited = await core.as(null, "/api/auth/register", { json: registerBody("onetoomany"), headers: ip });
    expect([limited.status, (await limited.json()).error.code]).toEqual([429, "rate_limited"]);
    expect(core.auth.users.byUsername("onetoomany")).toBeNull();
    now += 3601_000;
    expect((await core.as(null, "/api/auth/register", { json: registerBody("onetoomany"), headers: ip })).status).toBe(201);
    // simultaneous redemption of one invite
    const inv = (await invite(core)).body;
    const results = await Promise.all(["race.a", "race.b", "race.c"].map((u) => reg(core, inv.token, registerBody(u))));
    expect(results.map((r) => r.status).sort()).toEqual([201, 410, 410]);
    expect(["race.a", "race.b", "race.c"].filter((u) => core.auth.users.byUsername(u)).length).toBe(1);
    // switching the mode at runtime
    await core.as("admin", "/api/admin/settings", { method: "PATCH", json: { registration: "invite" } });
    expect((await core.as(null, "/api/auth/register", { json: registerBody("nolonger"), headers: freshIp() })).status).toBe(403);
    expect(await (await core.as("admin", "/api/admin/settings")).json()).toMatchObject({ registration: "invite", usersCanInvite: false, guestEditLinks: true, guestExport: true, maxLinksPerProject: 20 });
    expect(core.auth.audit.list({ kind: "settings_update" }).length).toBe(1);
  });

  test("a failed registration leaves the invite usable", async () => {
    const { core } = await setup({ env: { REGISTRATION: "invite" } });
    const inv = (await invite(core)).body;
    expect((await reg(core, inv.token, registerBody("alice"))).status).toBe(409);
    // display names: 1-32 characters, no control characters; the invite survives a refused name
    for (const displayName of ["bell\u0007", "y".repeat(33)]) expect((await reg(core, inv.token, registerBody("fresh.name", { displayName }))).status).toBe(400);
    expect(core.auth.invites.byToken(inv.token)!.used_at).toBeNull();
    const ok = await reg(core, inv.token, registerBody("fresh.name"));
    expect(ok.status).toBe(201);
    // a new account gets a random PRESET icon and colour (never chosen by the registrant, never the robot)
    const u = core.auth.users.byUsername("fresh.name")!;
    expect(AVATAR_ICONS as readonly string[]).toContain(u.icon);
    expect(IDENTITY_COLORS as readonly string[]).toContain(u.color);
    const admin = await core.as("admin", "/api/admin/users", { json: { username: "by.admin", displayName: "tab\there" } });
    expect(admin.status).toBe(400);
    const admin2 = core.auth.users.byUsername("by.admin");
    expect(admin2).toBeNull();
    expect((await core.as("admin", `/api/admin/users/${u.id}`, { method: "PATCH", json: { displayName: "ctrl\u0001" } })).status).toBe(400);
  });

  test("admin settings: validation, admin only", async () => {
    const { core } = await setup();
    expect((await core.as("alice", "/api/admin/settings")).status).toBe(403);
    expect((await core.as("admin", "/api/admin/settings", { method: "PATCH", json: { registration: "everyone" } })).status).toBe(400);
    expect((await core.as("admin", "/api/admin/settings", { method: "PATCH", json: { bogus: true } })).status).toBe(400);
  });
});

describe("users lookup", () => {
  test("prefix search, max 10, only public fields, no self / disabled, escaped LIKE, rate limited, accounts only", async () => {
    const { core } = await setup();
    for (let i = 0; i < 12; i++) await core.addUser(`zed${String(i).padStart(2, "0")}`);
    await core.addUser("100%real");
    const disabled = await core.addUser("zedgone");
    core.auth.users.setDisabled(disabled, true);
    core.db.query("UPDATE users SET display_name = 'Marie Curie' WHERE username = 'vic'").run();
    const look = async (q: string, who = "alice") => (await (await core.as(who, `/api/users/lookup?q=${encodeURIComponent(q)}`)).json()) as { id: string; username: string }[];
    const zed = await look("ZED");
    expect(zed).toHaveLength(10);
    expect(zed.map((u) => u.username)).not.toContain("zedgone");
    expect(Object.keys(zed[0]!).sort()).toEqual(["color", "displayName", "icon", "id", "username"]);
    expect((await look("curie"))[0]!.username).toBe("vic"); // a word of the display name
    expect((await look("mar"))[0]!.username).toBe("vic");
    expect((await look("ali")).map((u) => u.username)).toEqual([]); // self excluded
    expect((await look("ali", "eve")).map((u) => u.username)).toEqual(["alice"]);
    expect((await look("%")).map((u) => u.username)).toEqual([]); // wildcard is not a wildcard
    expect((await look("100%")).map((u) => u.username)).toEqual(["100%real"]);
    expect(await look("")).toEqual([]);
    expect((await core.as(null, "/api/users/lookup?q=a")).status).toBe(401);
    for (let i = 0; i < 60; i++) await look("zed", "oscar");
    expect((await core.as("oscar", "/api/users/lookup?q=zed")).status).toBe(429);
    expect((await look("zed", "eve")).length).toBe(10); // per user
  });
});

describe("clone", () => {
  test("copies files, directories, assets and the main file, but no versions, comments, authorship, activity or agent logs", async () => {
    const { core, f } = await setup();
    await core.store.createDir(f.pid, "empty-dir");
    await core.store.writeText(f.pid, "chapters/one.typ", "= One\n");
    await core.store.writeText(f.pid, "start.typ", "#include \"chapters/one.typ\"\n");
    await core.store.setMainFile(f.pid, "start.typ");
    const asset = (await core.store.readAll(f.pid)).assets[f.assetPath]!;
    const original = await core.store.getAssetBytes(f.pid, f.assetPath);

    const res = await core.as("alice", `/api/projects/${f.pid}/clone`, { json: { name: "  My copy " } });
    expect(res.status).toBe(201);
    const copy = await res.json();
    expect(copy).toMatchObject({ name: "My copy", mainFile: "start.typ", ownerId: core.ids.alice, role: "owner", skipped: [] });
    expect(copy.id).not.toBe(f.pid);
    const all = await core.store.readAll(copy.id);
    expect(Object.keys(all.files).sort()).toEqual(["agent.typ", "chapters/one.typ", "main.typ", "start.typ"]);
    expect(all.files["main.typ"]).toBe("= Title\nHello fixture world\n");
    expect(Object.keys(all.assets)).toEqual([f.assetPath]);
    expect(all.assets[f.assetPath]!.hash).toBe(asset.hash);
    expect(await core.store.getAssetBytes(copy.id, f.assetPath)).toEqual(original);
    expect((await core.store.tree(copy.id)).some((e) => e.type === "dir" && e.path === "empty-dir")).toBe(true);
    // no history of the original
    expect(await core.store.listThreads(copy.id, { includeResolved: true })).toEqual([]);
    expect((await core.store.listVersions(copy.id)).length).toBe(0);
    expect(await core.store.listAgentSessions(copy.id)).toEqual([]);
    const activity = await core.store.listActivity(copy.id, { limit: 50 });
    expect(activity.map((a) => a.kind)).toEqual(["create"]);
    // authorship: every character is attributed to the server, none to the original authors
    const authors = JSON.stringify(Object.fromEntries((await import("@typst-collab/shared")).getAuthors(core.store.docs.acquire(copy.id).doc)));
    expect(authors).not.toContain("Alice");
    // independent lifecycle: deleting the copy does not touch the original's blobs
    expect((await core.as("alice", `/api/projects/${copy.id}`, { method: "DELETE" })).status).toBe(200);
    expect(await core.store.getAssetBytes(f.pid, f.assetPath)).toEqual(original);
    expect(core.auth.audit.list({ kind: "project_clone" }).length).toBe(1);
  });

  test("who may clone: owner/admin always; members only with allowClone (set by the owner or via a clone-enabled link); guests need an account", async () => {
    const { core, f } = await setup();
    const clone = (who: string) => core.as(who, `/api/projects/${f.pid}/clone`, { json: {} });
    expect((await clone("admin")).status).toBe(201);
    for (const who of ["eve", "carl", "vic"]) {
      const r = await clone(who);
      expect([who, r.status, (await r.json()).error.code]).toEqual([who, 403, "clone_not_allowed"]);
    }
    expect((await clone("oscar")).status).toBe(404);
    // the owner allows eve
    const put = await core.as("alice", `/api/projects/${f.pid}/members`, { method: "PUT", json: { username: "eve", role: "editor", allowClone: true } });
    expect((await put.json()).members.find((m: { username: string }) => m.username === "eve").allowClone).toBe(true);
    const eveCopy = await clone("eve");
    expect(eveCopy.status).toBe(201);
    expect(await eveCopy.json()).toMatchObject({ ownerId: core.ids.eve, name: "Fixture (copy)" });
    // changing the role keeps the flag unless it is set again
    await core.as("alice", `/api/projects/${f.pid}/members`, { method: "PUT", json: { username: "eve", role: "commenter" } });
    expect((await clone("eve")).status).toBe(201);
    await core.as("alice", `/api/projects/${f.pid}/members`, { method: "PUT", json: { username: "eve", role: "commenter", allowClone: false } });
    expect((await clone("eve")).status).toBe(403);
    // a link with allow_clone grants it to accounts that join through it
    const link = (await createLink(core, f.pid, { role: "viewer", allowClone: true })).body;
    await core.as("oscar", `/api/shares/${link.token}/join`, { json: {}, headers: freshIp() });
    expect((await clone("oscar")).status).toBe(201);
    // guests (even through an allow_clone link) have no account to copy into
    const g = makeGuest(core, f.pid, "viewer", { link: { allowClone: true } });
    const gr = await core.as(null, `/api/projects/${f.pid}/clone`, { json: {}, headers: { cookie: g.cookie } });
    expect([gr.status, (await gr.json()).error.code]).toEqual([403, "account_required"]);
    expect((await core.as(null, `/api/projects/${f.pid}/clone`, { json: {} })).status).toBe(401);
  });

  test("GET /access reports canClone: owner/admin always, members by their flag, guests by the link", async () => {
    const { core, f } = await setup();
    const can = async (who: string) => (await (await core.as(who, `/api/projects/${f.pid}/access`)).json()).canClone;
    expect(await can("alice")).toBe(true);
    expect(await can("admin")).toBe(true);
    expect(await can("mona")).toBe(true); // managers clone like owners
    for (const who of ["eve", "carl", "vic"]) expect([who, await can(who)]).toEqual([who, false]);
    await core.as("alice", `/api/projects/${f.pid}/members`, { method: "PUT", json: { username: "vic", role: "viewer", allowClone: true } });
    expect(await can("vic")).toBe(true);
    expect((await core.as("vic", `/api/projects/${f.pid}/clone`, { json: {} })).status).toBe(201); // what the flag says is what the endpoint does
    const link = (await createLink(core, f.pid, { role: "viewer", allowClone: true })).body;
    await core.as("oscar", `/api/shares/${link.token}/join`, { json: {}, headers: freshIp() });
    expect(await can("oscar")).toBe(true);
    const yes = makeGuest(core, f.pid, "viewer", { link: { allowClone: true } }), no = makeGuest(core, f.pid, "viewer");
    const asGuest = async (g: { cookie: string }) => (await (await core.as(null, `/api/projects/${f.pid}/access`, { headers: { cookie: g.cookie } })).json()).canClone;
    expect(await asGuest(yes)).toBe(true); // (the copy itself needs an account: 403 account_required)
    expect(await asGuest(no)).toBe(false);
    // none mode: everything is allowed
    const open = track(await makeCore());
    const p = await open.store.createProject({ name: "p" });
    expect(await (await open.app.request(`/api/projects/${p.id}/access`)).json()).toEqual({ role: "owner", canEdit: true, canComment: true, canManage: true, canDelete: true, canTransfer: true, canClone: true });
  });

  test("none mode: clone works (it is not an account feature), everything else of P2 answers 404 auth_disabled", async () => {
    const core = track(await makeCore());
    const p = await core.store.createProject({ name: "open", templateId: "blank" });
    const res = await core.app.request(`/api/projects/${p.id}/clone`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ name: "open (copy)", skipped: [] });
    expect((await core.app.request(`/api/projects/${p.id}/clone`, { method: "POST" })).status).toBe(201); // body optional
    const json = { "content-type": "application/json" };
    const cases: [string, string, unknown?][] = [
      ["GET", `/api/projects/${p.id}/shares`], ["POST", `/api/projects/${p.id}/shares`, { role: "viewer" }], ["PATCH", `/api/projects/${p.id}/shares/x`, { revoked: true }], ["DELETE", `/api/projects/${p.id}/shares/x`],
      ["POST", "/api/shares/resolve", { token: "x".repeat(43) }], ["POST", `/api/shares/${"x".repeat(43)}/join`, {}], ["GET", `/api/invites/${"x".repeat(43)}`],
      ["POST", `/api/invites/${"x".repeat(43)}/register`, { username: "abc", password: "long-enough-password" }], ["POST", "/api/auth/register", { username: "abc", password: "long-enough-password" }],
      ["GET", "/api/users/lookup?q=a"], ["GET", "/api/admin/invites"], ["POST", "/api/admin/invites", {}], ["DELETE", "/api/admin/invites/x"], ["GET", "/api/admin/settings"], ["PATCH", "/api/admin/settings", { guestExport: false }],
    ];
    for (const [method, path, body] of cases) {
      const r = await core.app.request(path, { method, headers: json, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      expect([method, path, r.status, (await r.json()).error.code]).toEqual([method, path, 404, "auth_disabled"]);
    }
    expect(await (await core.app.request("/api/auth/config")).json()).toMatchObject({ mode: "none", registration: "closed", guestEditLinks: false, guestExport: false, usersCanInvite: false });
  });
});

describe("transfer", () => {
  test("keepAccess keeps the previous owner as editor / commenter / viewer (or not at all); audited", async () => {
    const { core } = await setup();
    const make = async () => (await (await core.as("alice", "/api/projects", { json: { name: "t" } })).json()).id as string;
    const run = async (body: Record<string, unknown>) => {
      const id = await make();
      const r = await core.as("alice", `/api/projects/${id}/transfer`, { json: { username: "eve", ...body } });
      expect(r.status).toBe(200);
      expect(core.auth.access.ownerOf(id)).toBe(core.ids.eve!);
      return core.auth.access.memberRole(id, core.ids.alice!);
    };
    expect(await run({})).toBeNull();
    expect(await run({ keepAccess: false })).toBeNull();
    expect(await run({ keepAccess: true })).toBe("editor");
    expect(await run({ keepAsEditor: true })).toBe("editor");
    expect(await run({ keepAccess: "viewer" })).toBe("viewer");
    expect(await run({ keepAccess: "commenter" })).toBe("commenter");
    const kept = core.auth.audit.list({ kind: "project_transfer", limit: 20 }).map((e) => e.detail?.keepAccess);
    expect(kept).toEqual(expect.arrayContaining(["editor", "viewer", "commenter", null]));
    // the new owner has the rights, the old one only what was kept
    const id = await make();
    await core.as("alice", `/api/projects/${id}/transfer`, { json: { username: "eve", keepAccess: "viewer" } });
    expect((await core.as("alice", `/api/projects/${id}`, { method: "PATCH", json: { name: "x" } })).status).toBe(403);
    expect((await core.as("eve", `/api/projects/${id}`, { method: "PATCH", json: { name: "x" } })).status).toBe(200);
  });
});

describe("admins and memberships", () => {
  test("an admin who is added to a project as a member keeps full admin rights on it", async () => {
    const { core, f } = await setup();
    // the owner adds the admin as a mere viewer
    const put = await core.as("alice", `/api/projects/${f.pid}/members`, { method: "PUT", json: { username: "admin", role: "viewer" } });
    expect(put.status).toBe(200);
    const access = await (await core.as("admin", `/api/projects/${f.pid}/access`)).json();
    expect(access).toMatchObject({ role: "owner", canEdit: true, canManage: true });
    // still able to manage sharing, edit, and see it in the list as an admin
    expect((await createLink(core, f.pid, { role: "viewer" }, "admin")).status).toBe(201);
    const list = await (await core.as("admin", "/api/projects")).json();
    expect(list.find((p: { id: string }) => p.id === f.pid)).toMatchObject({ role: "owner" });
    // a plain user added as a viewer is still only a viewer
    await core.as("alice", `/api/projects/${f.pid}/members`, { method: "PUT", json: { username: "eve", role: "viewer" } });
    expect((await (await core.as("eve", `/api/projects/${f.pid}/access`)).json()).role).toBe("viewer");
  });
});
