import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import * as authProtocol from "y-protocols/auth";
import * as decoding from "lib0/decoding";
import { getFiles } from "@typst-collab/shared";
import { loadAuthConfig } from "../src/auth/config";
import { AttemptLimiter, IP_LOCK_CAP_MS, USER_LOCK_CAP_MS } from "../src/auth/limiter";
import { clientIp } from "../src/auth/request";
import { AuthService } from "../src/auth/service";
import { migrate } from "../src/core/db";
import { serve } from "../src/core/app";
import { wsTuning } from "../src/auth/ws";
import { makeAccounts, makeGuest, PASSWORD, seedProject, seedUsers } from "./auth-helpers";
import { sleep, until } from "./helpers";

setDefaultTimeout(60_000);
const cleanups: (() => void)[] = [];
afterEach(() => { for (const c of cleanups.splice(0).reverse()) { try { c(); } catch { /* gone */ } } wsTuning.noticeEveryMs = 5000; });
const json = async <T = any>(r: Response) => (await r.json()) as T;

describe("first-boot race (setup state)", () => {
  const freshAuth = () => {
    const db = new Database(":memory:");
    migrate(db);
    const mk = () => new AuthService({ db, config: { ...loadAuthConfig({ AUTH_MODE: "accounts" }), hashCost: { memoryCost: 1024, timeCost: 1 } }, publicUrl: null, version: "t" });
    return { db, mk };
  };

  test("concurrent bootstraps (same instance, or two servers on one database) create exactly one administrator and one consistent setup state", async () => {
    const { db, mk } = freshAuth();
    const a = mk(), b = mk();
    await Promise.all([a.bootstrap(), b.bootstrap(), a.bootstrap(), b.bootstrap(), a.bootstrap()]);
    const admins = db.query<{ id: string; must_change_password: number }, []>("SELECT id, must_change_password FROM users").all();
    expect(admins).toHaveLength(1);
    expect(admins[0]!.must_change_password).toBe(1);
    expect(a.settings.get("setup_pending")).toBe(admins[0]!.id);
    expect(b.settings.get("setup_pending")).toBe(admins[0]!.id);
    expect(a.setupRequired() && b.setupRequired()).toBe(true);
    expect(db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM audit_log WHERE kind = 'bootstrap_admin'").get()!.n).toBe(1);
  });

  test("with ADMIN_PASSWORD there is no setup state, still exactly one admin", async () => {
    const { db } = freshAuth();
    const mk = () => new AuthService({ db, config: { ...loadAuthConfig({ AUTH_MODE: "accounts", ADMIN_PASSWORD: PASSWORD }), hashCost: { memoryCost: 1024, timeCost: 1 } }, publicUrl: null, version: "t" });
    const a = mk(), b = mk();
    await Promise.all([a.bootstrap(), b.bootstrap()]);
    expect(db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM users").get()!.n).toBe(1);
    expect(a.setupRequired()).toBe(false);
  });

  test("a burst of first requests: every login succeeds as the one admin, anonymous callers see setup_required, one password change wins", async () => {
    const core = await makeAccounts({ setup: true });
    cleanups.push(() => core.cleanup());
    expect(core.auth.users.count()).toBe(1);
    const logins = await Promise.all(Array.from({ length: 8 }, () => core.as(null, "/api/auth/login", { json: { username: "admin", password: "admin" } })));
    expect(logins.map((r) => r.status)).toEqual(Array(8).fill(200));
    for (const r of logins) expect(await json(r)).toMatchObject({ mustChangePassword: true, setupRequired: true });
    const anon = await Promise.all(Array.from({ length: 6 }, () => core.as(null, "/api/projects")));
    expect(anon.map((r) => r.status)).toEqual(Array(6).fill(403));
    expect((await json(anon[0]!)).error.code).toBe("setup_required");
    const cookies = logins.map((r) => (r.headers.get("set-cookie") ?? "").split(";")[0]!);
    const change = (cookie: string, n: number) => core.as(null, "/api/auth/change-password", { headers: { cookie }, json: { currentPassword: "admin", newPassword: `Brand-New-Pass-${n}-xyz` } });
    const results = await Promise.all([change(cookies[0]!, 1), change(cookies[1]!, 2), change(cookies[2]!, 3)]);
    const ok = results.filter((r) => r.status === 200);
    expect(ok.length).toBeGreaterThanOrEqual(1); // (sessions are revoked / the current password changed under the others: they are refused)
    expect(core.auth.users.count()).toBe(1);
    expect(core.auth.setupRequired()).toBe(false);
    expect(core.auth.settings.get("setup_pending")).toBe(false);
    expect(core.auth.users.firstAdmin()!.must_change_password).toBe(0);
  });
});

describe("TRUST_PROXY and forwarded headers", () => {
  const req = (xff?: string, real?: string) => new Request("http://x/", { headers: { ...(xff ? { "x-forwarded-for": xff } : {}), ...(real ? { "x-real-ip": real } : {}) } });
  const server = (addr: string) => ({ requestIP: () => ({ address: addr }) });
  const acct = (trustProxy: number) => ({ mode: "accounts" as const, trustProxy });

  test("0: forwarded headers are ignored, the socket address counts", () => {
    expect(clientIp(req("6.6.6.6, 7.7.7.7", "8.8.8.8"), server("10.0.0.5"), acct(0))).toBe("10.0.0.5");
  });
  test("1: only the last hop (the one our proxy appended) is trusted; a client-supplied leftmost entry changes nothing", () => {
    expect(clientIp(req("6.6.6.6, 203.0.113.9"), server("10.0.0.5"), acct(1))).toBe("203.0.113.9");
    expect(clientIp(req("1.1.1.1, 2.2.2.2, 203.0.113.9"), server("10.0.0.5"), acct(1))).toBe("203.0.113.9");
    expect(clientIp(req("203.0.113.9"), server("10.0.0.5"), acct(1))).toBe("203.0.113.9");
    expect(clientIp(req(undefined), server("10.0.0.5"), acct(1))).toBe("10.0.0.5");
  });
  test("2: the second entry from the right is the client, anything left of it is attacker-controlled", () => {
    expect(clientIp(req("spoof.me, 198.51.100.7, 10.1.1.1"), server("10.0.0.5"), acct(2))).toBe("198.51.100.7");
    expect(clientIp(req("9.9.9.9, 6.6.6.6, 198.51.100.7, 10.1.1.1"), server("10.0.0.5"), acct(2))).toBe("198.51.100.7");
  });
  test("garbage in the header never becomes an address", () => {
    expect(clientIp(req("<script>, not-an-ip"), server("10.0.0.5"), acct(1))).toBe("10.0.0.5");
    expect(clientIp(req("1.2.3.4".repeat(20)), server("10.0.0.5"), acct(1))).toBe("10.0.0.5");
  });
  test("none mode keeps the legacy behaviour (first hop), by design", () => {
    expect(clientIp(req("6.6.6.6, 7.7.7.7"), server("10.0.0.5"), { mode: "none", trustProxy: 0 })).toBe("6.6.6.6");
  });

  test("TRUST_PROXY=1: rotating the leftmost X-Forwarded-For entry does not dodge the sign-in lock, the audit records the proxy-appended address", async () => {
    const core = await makeAccounts({ env: { TRUST_PROXY: "1", LOGIN_MAX_PER_USER: "3" } });
    cleanups.push(() => core.cleanup());
    await seedUsers(core);
    const attempt = (spoof: string, last = "203.0.113.9", user = "alice") => core.as(null, "/api/auth/login", { headers: { "x-forwarded-for": `${spoof}, ${last}` }, json: { username: user, password: "wrong-password-1" } });
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) statuses.push((await attempt(`10.77.0.${i}`)).status);
    expect(statuses).toEqual([401, 401, 401, 429, 429]);
    expect((await attempt("10.77.9.9", "203.0.113.10")).status).toBe(401); // another real client address is not locked
    const fails = core.auth.audit.list({ kind: "login_fail" });
    expect(new Set(fails.map((e) => e.actorIp))).toEqual(new Set(["203.0.113.9", "203.0.113.10"]));
    // the correct password from the locked address is refused too (the owner at that address waits), but not from elsewhere
    const own = (last: string) => core.as(null, "/api/auth/login", { headers: { "x-forwarded-for": `1.2.3.4, ${last}` }, json: { username: "alice", password: PASSWORD } });
    expect((await own("203.0.113.9")).status).toBe(429);
    expect((await own("198.51.100.77")).status).toBe(200);
  });

  test("TRUST_PROXY=1: public endpoints are rate limited per proxy-appended address, not per spoofed one", async () => {
    const core = await makeAccounts({ env: { TRUST_PROXY: "1", RATE_LIMIT_SHARE_RESOLVE_PER_MIN: "3" } });
    cleanups.push(() => core.cleanup());
    const hit = (i: number) => core.as(null, "/api/shares/resolve", { headers: { "x-forwarded-for": `10.0.0.${i}, 203.0.113.50` }, json: { token: "nope" } });
    const out: number[] = [];
    for (let i = 0; i < 5; i++) out.push((await hit(i)).status);
    expect(out.slice(0, 3).every((s) => s !== 429)).toBe(true);
    expect(out.slice(3)).toEqual([429, 429]);
  });

  test("TRUST_PROXY=0 (real socket): X-Forwarded-For / X-Real-IP are ignored for locks and for the recorded address", async () => {
    const core = await makeAccounts({ env: { TRUST_PROXY: "0", LOGIN_MAX_PER_USER: "3" } });
    cleanups.push(() => core.cleanup());
    await seedUsers(core);
    const server = serve(core.app, 0);
    cleanups.push(() => server.stop(true));
    const attempt = (i: number) => fetch(`http://localhost:${server.port}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json", origin: `http://localhost:${server.port}`, "x-forwarded-for": `66.66.66.${i}`, "x-real-ip": `77.77.77.${i}` }, body: JSON.stringify({ username: "alice", password: "wrong-password-1" }) });
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) statuses.push((await attempt(i)).status);
    expect(statuses).toEqual([401, 401, 401, 429, 429]);
    const ips = core.auth.audit.list({ kind: "login_fail" }).map((e) => e.actorIp ?? "");
    expect(ips.every((ip) => /^(127\.0\.0\.1|::1)$/.test(ip))).toBe(true);
  });
});

describe("sign-in and public-endpoint limits are configurable", () => {
  test("LOGIN_MAX_PER_IP locks an address after N failures for ANY username; the lock is progressive and capped", async () => {
    let now = 1_800_000_000_000;
    const core = await makeAccounts({ env: { LOGIN_MAX_PER_IP: "4", LOGIN_MAX_PER_USER: "50" }, now: () => now });
    cleanups.push(() => core.cleanup());
    await seedUsers(core);
    const login = (user: string, pw = "wrong-password-1", ip = "203.0.113.1") => core.as(null, "/api/auth/login", { headers: { "x-forwarded-for": ip }, json: { username: user, password: pw } });
    for (const u of ["a1", "a2", "a3", "a4"]) expect((await login(u)).status).toBe(401);
    const blocked = await login("alice", PASSWORD);
    expect([blocked.status, (await json(blocked)).error.code]).toEqual([429, "too_many_attempts"]); // even the right password
    expect(Number(blocked.headers.get("retry-after") ?? "60")).toBeGreaterThan(0);
    expect((await login("alice", PASSWORD, "203.0.113.2")).status).toBe(200); // another address is unaffected
    now += 61_000; // lock over
    expect((await login("alice", PASSWORD)).status).toBe(200);
  });

  test("lock durations double per failure, never beyond the caps (15 min per address+user, 1 h per address), and unknown users behave like known ones", () => {
    let now = 1_800_000_000_000;
    const db = new Database(":memory:");
    migrate(db);
    const lim = new AttemptLimiter(db, () => now);
    const lockSecs: number[] = [];
    for (let i = 0; i < 12; i++) {
      const s = lim.fail("iu:1.1.1.1|ghost", 3, USER_LOCK_CAP_MS);
      if (s) { lockSecs.push(s); now += s * 1000 + 1; } // wait out each lock, then fail again
    }
    expect(lockSecs.slice(0, 4)).toEqual([60, 120, 240, 480]);
    expect(Math.max(...lockSecs)).toBe(USER_LOCK_CAP_MS / 1000);
    const ip: number[] = [];
    for (let i = 0; i < 20; i++) { const s = lim.fail("ip:2.2.2.2", 2, IP_LOCK_CAP_MS); if (s) { ip.push(s); now += s * 1000 + 1; } }
    expect(Math.max(...ip)).toBe(IP_LOCK_CAP_MS / 1000);
    // a success (clear) resets the owner immediately once the lock has run out
    lim.clear("iu:1.1.1.1|ghost");
    expect(lim.check("iu:1.1.1.1|ghost")).toEqual({ allowed: true });
  });

  test("the public per-address limits come from the environment: share resolve, registration, invite info (0 = unlimited)", async () => {
    const core = await makeAccounts({ env: { RATE_LIMIT_SHARE_RESOLVE_PER_MIN: "2", RATE_LIMIT_INVITE_INFO_PER_MIN: "0" } });
    cleanups.push(() => core.cleanup());
    const resolve = () => core.as(null, "/api/shares/resolve", { headers: { "x-forwarded-for": "203.0.113.5" }, json: { token: "nope" } });
    expect([(await resolve()).status === 429, (await resolve()).status === 429, (await resolve()).status === 429]).toEqual([false, false, true]);
    for (let i = 0; i < 40; i++) expect((await core.as(null, "/api/invites/nope", { headers: { "x-forwarded-for": "203.0.113.6" } })).status).not.toBe(429);
    const defaults = (await makeAccounts({})).config.auth.limits;
    expect([defaults.loginMaxPerUser, defaults.loginMaxPerIp, defaults.rateLimitShareResolvePerMin, defaults.rateLimitRegisterPerHour, defaults.rateLimitInviteInfoPerMin, defaults.rateLimitLookupPerMin]).toEqual([10, 60, 30, 10, 30, 60]);
  });

  test("invalid values fail at startup with the variable named", () => {
    for (const [k, v] of [["LOGIN_MAX_PER_IP", "0"], ["LOGIN_MAX_PER_USER", "x"], ["RATE_LIMIT_SHARE_RESOLVE_PER_MIN", "-5"], ["RATE_LIMIT_REGISTER_PER_HOUR", "1.5"]] as const) {
      expect(() => loadAuthConfig({ AUTH_MODE: "accounts", [k]: v })).toThrow(new RegExp(k));
    }
  });
});

describe("live guest toggles reach connections that are already open", () => {
  test("guest_edit_links off: an open editor guest websocket becomes read-only at once (edits stop applying, notice sent); guest_export off closes exports", async () => {
    const core = await makeAccounts({ modules: false });
    cleanups.push(() => core.cleanup());
    await seedUsers(core);
    const f = await seedProject(core);
    const g = makeGuest(core, f.pid, "editor");
    const server = serve(core.app, 0);
    cleanups.push(() => server.stop(true));
    wsTuning.noticeEveryMs = 0;
    class S extends WebSocket { constructor(url: string | URL) { super(url, { headers: { cookie: g.cookie, origin: `http://localhost:${server.port}` } } as never); } }
    const doc = new Y.Doc();
    const provider = new WebsocketProvider(`ws://localhost:${server.port}/ws/yjs`, f.pid, doc, { WebSocketPolyfill: S as never, disableBc: true });
    cleanups.push(() => provider.destroy());
    const denied: string[] = [];
    provider.messageHandlers[2] = (_e: unknown, dec: decoding.Decoder, p: WebsocketProvider) => { authProtocol.readAuthMessage(dec, p.doc, (_d: Y.Doc, reason: string) => denied.push(reason)); };
    await until(() => provider.synced);
    getFiles(doc).get("main.typ")!.insert(0, "guest edit 1\n");
    await until(async () => ((await core.store.readText(f.pid, "main.typ")) ?? "").startsWith("guest edit 1"));
    expect((await core.as(null, `/api/projects/${f.pid}/export.zip`, { headers: { cookie: g.cookie } })).status).toBe(200);

    expect((await core.as("admin", "/api/admin/settings", { method: "PATCH", json: { guestEditLinks: false, guestExport: false } })).status).toBe(200);
    await until(() => denied.includes("read-only:commenter"), 8000); // the open socket was told straight away
    const before = (await core.store.readText(f.pid, "main.typ"))!;
    getFiles(doc).get("main.typ")!.insert(0, "guest edit 2\n");
    await sleep(500);
    expect(await core.store.readText(f.pid, "main.typ")).toBe(before); // not applied
    const exp = await core.as(null, `/api/projects/${f.pid}/export.zip`, { headers: { cookie: g.cookie } });
    expect([exp.status, (await json(exp)).error.code]).toEqual([403, "guest_export_disabled"]);
    expect((await core.as("vic", `/api/projects/${f.pid}/export.zip`)).status).toBe(200); // accounts are not guests

    // switching back is picked up by the access check (a client whose edits were refused in between must reconnect: its Yjs clocks have a gap)
    await core.as("admin", "/api/admin/settings", { method: "PATCH", json: { guestEditLinks: true, guestExport: true } });
    expect((await core.as(null, `/api/projects/${f.pid}/export.zip`, { headers: { cookie: g.cookie } })).status).toBe(200);
    const doc2 = new Y.Doc();
    class S2 extends WebSocket { constructor(url: string | URL) { super(url, { headers: { cookie: g.cookie, origin: `http://localhost:${server.port}` } } as never); } }
    const p2 = new WebsocketProvider(`ws://localhost:${server.port}/ws/yjs`, f.pid, doc2, { WebSocketPolyfill: S2 as never, disableBc: true });
    cleanups.push(() => p2.destroy());
    await until(() => p2.synced);
    getFiles(doc2).get("main.typ")!.insert(0, "guest edit 3\n");
    await until(async () => ((await core.store.readText(f.pid, "main.typ")) ?? "").includes("guest edit 3"), 8000);
  });
});
