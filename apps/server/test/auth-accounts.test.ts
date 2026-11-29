import { afterEach, describe, expect, test , setDefaultTimeout } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COOKIE_HOST, COOKIE_PLAIN } from "../src/auth/cookies";
import { checkPassword } from "../src/auth/passwords";
import { hashToken } from "../src/auth/tokens";
import { ADMIN_PASSWORD, makeAccounts, ORIGIN, PASSWORD, seedUsers, type AccountsCore } from "./auth-helpers";
import { Database } from "bun:sqlite";
import { migrate } from "../src/core/db";
import { makeCore, MemoryBlobStore } from "./helpers";

// CPU-starved CI machines: websocket round trips and argon2 can take seconds, not milliseconds
setDefaultTimeout(30_000);

const cores: { cleanup(): void }[] = [];
const track = <T extends { cleanup(): void }>(c: T) => (cores.push(c), c);
afterEach(() => { for (const c of cores.splice(0)) c.cleanup(); });

const login = (core: AccountsCore, username: string, password: string, headers: Record<string, string> = {}) =>
  core.as(null, "/api/auth/login", { json: { username, password }, headers });
const cookieOf = (res: Response) => res.headers.getSetCookie().map((c) => c.split(";")[0]!).find((c) => c.startsWith("tc_session=") || c.startsWith("__Host-tc_session="));

describe("bootstrap", () => {
  test("first start creates admin/admin in setup state; ADMIN_* env skips setup; never re-created or reset", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tc-boot-"));
    const blobs = new MemoryBlobStore();
    try {
      let core = track(await makeAccounts({ setup: true, dir, blobs }));
      expect(core.auth.users.count()).toBe(1);
      const u = core.auth.users.byUsername("admin")!;
      expect(u).toMatchObject({ role: "admin", must_change_password: 1 });
      expect(await Bun.password.verify("admin", u.password_hash)).toBe(true);
      expect(u.password_hash.startsWith("$argon2id$")).toBe(true);
      expect(core.auth.setupRequired()).toBe(true);
      // a changed password survives restarts; the default is never re-applied
      const hash = await core.auth.passwords.hash("a-brand-new-secret");
      core.auth.users.setPassword(u.id, hash, false);
      core.auth.settings.set("setup_pending", false);
      core.cleanup();
      core = track(await makeAccounts({ setup: true, dir, blobs }));
      expect(core.auth.users.count()).toBe(1);
      expect(core.auth.users.byUsername("admin")!.password_hash).toBe(hash);
      expect(core.auth.setupRequired()).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }

    const env = track(await makeAccounts({ env: { ADMIN_USERNAME: "root", ADMIN_PASSWORD: "an-excellent-password" } }));
    expect(env.auth.users.byUsername("root")).toMatchObject({ role: "admin", must_change_password: 0 });
    expect(env.auth.setupRequired()).toBe(false);
  });

  test("a weak ADMIN_PASSWORD fails startup with a clear message", async () => {
    await expect(makeAccounts({ env: { ADMIN_PASSWORD: "short" } })).rejects.toThrow(/ADMIN_PASSWORD rejected/);
  });

  test("ownerless projects (from none mode) are assigned to the admin, on every accounts start", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tc-migrate-"));
    const blobs = new MemoryBlobStore();
    try {
      const open = track(await makeCore({ dir, blobs }));
      const a = await open.store.createProject({ name: "old one", templateId: "blank" });
      const b = await open.store.createProject({ name: "old two" });
      expect(open.db.query("SELECT owner_id FROM projects WHERE id = ?").get(a.id)).toEqual({ owner_id: null });
      open.cleanup();
      let core = track(await makeAccounts({ dir, blobs }));
      const admin = core.auth.users.byUsername("admin")!;
      for (const p of [a, b]) expect(core.auth.access.ownerOf(p.id)).toBe(admin.id);
      // switching to none and back: projects created meanwhile are adopted too; nothing is deleted
      core.cleanup();
      const none = track(await makeCore({ dir, blobs }));
      const c = await none.store.createProject({ name: "while open" });
      none.cleanup();
      core = track(await makeAccounts({ dir, blobs }));
      expect(core.auth.access.ownerOf(c.id)).toBe(core.auth.users.byUsername("admin")!.id);
      expect((await core.store.listProjects()).length).toBe(3);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("setup state", () => {
  test("only login, change-password, logout and auth/config (and /me) work until the admin picks a password", async () => {
    const core = track(await makeAccounts({ setup: true }));
    expect(await (await core.as(null, "/api/auth/config")).json()).toMatchObject({ mode: "accounts", setupRequired: true, registration: "closed", showIps: "everyone" });
    expect((await core.as(null, "/api/health")).status).toBe(200);
    const denied = await core.as(null, "/api/projects");
    expect(denied.status).toBe(403);
    expect((await denied.json()).error.code).toBe("setup_required");

    const res = await login(core, "admin", "admin");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ mustChangePassword: true, setupRequired: true, user: { username: "admin", role: "admin" } });
    expect(JSON.stringify(body)).not.toContain("password_hash");
    const cookie = cookieOf(res)!;
    for (const path of ["/api/projects", "/api/templates", "/api/config", "/api/session", "/api/auth/sessions", "/api/fonts/default"]) {
      const r = await core.as(null, path, { headers: { cookie } });
      expect([path, r.status, (await r.json()).error.code]).toEqual([path, 403, "setup_required"]);
    }
    expect((await core.as(null, "/api/auth/me", { headers: { cookie } })).status).toBe(200);

    // choosing a password lifts the lockdown
    const weak = await core.as(null, "/api/auth/change-password", { json: { currentPassword: "admin", newPassword: "short" }, headers: { cookie } });
    expect(weak.status).toBe(400);
    expect((await weak.json()).error.code).toBe("weak_password");
    const done = await core.as(null, "/api/auth/change-password", { json: { currentPassword: "admin", newPassword: "my-new-admin-secret" }, headers: { cookie } });
    expect(done.status).toBe(200);
    expect(await done.json()).toMatchObject({ ok: true, setupRequired: false, user: { mustChangePassword: false } });
    expect((await core.as(null, "/api/projects", { headers: { cookie } })).status).toBe(200);
    expect((await (await core.as(null, "/api/auth/config")).json()).setupRequired).toBe(false);
  });

  test("setup state belongs to the bootstrap admin: a second admin cannot lift it; replacing the bootstrap password does", async () => {
    const core = track(await makeAccounts({ setup: true }));
    const second = await core.addUser("second", { role: "admin", password: "second-admin-secret" });
    const bootstrapId = core.ids.admin!;
    expect(core.auth.settings.get("setup_pending")).toBe(bootstrapId);
    const c2 = cookieOf(await login(core, "second", "second-admin-secret"))!;
    expect((await core.as(null, "/api/projects", { headers: { cookie: c2 } })).status).toBe(403); // restricted although it has no forced change
    const changed = await core.as(null, "/api/auth/change-password", { json: { currentPassword: "second-admin-secret", newPassword: "second-admin-secret-2" }, headers: { cookie: c2 } });
    expect(changed.status).toBe(200);
    expect(core.auth.setupRequired()).toBe(true);
    expect((await core.as(null, "/api/projects", { headers: { cookie: c2 } })).status).toBe(403);
    expect((await login(core, "admin", "admin")).status).toBe(200); // the default credentials still work and still only reach the password screen
    // resetting (CLI / admin API) the bootstrap admin replaces the default password: setup is over
    await core.auth.resetPassword("admin", "some-temporary-pass");
    expect(core.auth.setupRequired()).toBe(false);
    expect(second).toBeTruthy();
    // legacy flag value `true` means "the first admin"
    core.auth.settings.set("setup_pending", true);
    expect(core.auth.setupRequired()).toBe(true);
    core.auth.clearSetupFor(core.ids.second!);
    expect(core.auth.setupRequired()).toBe(true);
    core.auth.clearSetupFor(bootstrapId);
    expect(core.auth.setupRequired()).toBe(false);
  });

  test("a per-user forced password change (admin reset) restricts only that user", async () => {
    const core = track(await makeAccounts());
    await seedUsers(core);
    core.auth.users.setPassword(core.ids.vic!, await core.auth.passwords.hash(PASSWORD), true);
    const r = await core.as("vic", "/api/projects");
    expect(r.status).toBe(403);
    expect((await r.json()).error.code).toBe("password_change_required");
    expect((await core.as("alice", "/api/projects")).status).toBe(200);
    expect((await core.as("vic", "/api/auth/me")).status).toBe(200);
  });
});

describe("login, logout, sessions, cookies", () => {
  test("login sets an HttpOnly SameSite=Lax cookie, /me works, logout kills the session; error messages are generic", async () => {
    const core = track(await makeAccounts());
    const res = await login(core, "ADMIN", ADMIN_PASSWORD); // usernames are case-insensitive
    expect(res.status).toBe(200);
    const raw = res.headers.getSetCookie()[0]!;
    expect(raw).toMatch(/^tc_session=[A-Za-z0-9_-]{43};/);
    expect(raw).toContain("HttpOnly");
    expect(raw).toContain("SameSite=Lax");
    expect(raw).toContain("Path=/");
    expect(raw).toMatch(/Max-Age=259\d{4}/); // 30 days
    expect(raw).not.toContain("Secure");
    const cookie = cookieOf(res)!;
    const me = await core.as(null, "/api/auth/me", { headers: { cookie } });
    expect(await me.json()).toMatchObject({ user: { username: "admin" }, mustChangePassword: false, setupRequired: false });

    // only the SHA-256 of the token is stored
    const token = cookie.split("=")[1]!;
    const rows = core.db.query<{ id_hash: string }, []>("SELECT id_hash FROM sessions").all();
    expect(rows.map((r) => r.id_hash)).toEqual([hashToken(token)]);
    expect(JSON.stringify(core.db.query("SELECT * FROM sessions").all())).not.toContain(token);

    const out = await core.as(null, "/api/auth/logout", { method: "POST", headers: { cookie } });
    expect(out.status).toBe(200);
    expect(out.headers.getSetCookie().join(";")).toContain("Max-Age=0");
    expect((await core.as(null, "/api/auth/me", { headers: { cookie } })).status).toBe(401);

    const bad = await login(core, "admin", "wrong-password-here");
    const unknown = await login(core, "nobody", "wrong-password-here");
    expect(bad.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(await bad.json()).toEqual(await unknown.json());
    const kinds = core.auth.audit.list().map((e) => e.kind);
    expect(kinds).toContain("login_ok");
    expect(kinds).toContain("login_fail");
    expect(kinds).toContain("logout");
  });

  test("cookie is __Host- prefixed and Secure over https (COOKIE_SECURE=auto) or when forced; false never", async () => {
    const core = track(await makeAccounts());
    const https = await login(core, "admin", ADMIN_PASSWORD, { "x-forwarded-proto": "https", origin: ORIGIN });
    const raw = https.headers.getSetCookie()[0]!;
    expect(raw.startsWith(`${COOKIE_HOST}=`)).toBe(true);
    expect(raw).toContain("; Secure");
    expect(raw).toContain("HttpOnly");
    const http = await login(core, "admin", ADMIN_PASSWORD);
    expect(http.headers.getSetCookie()[0]!.startsWith(`${COOKIE_PLAIN}=`)).toBe(true);
    // the __Host- cookie authenticates too
    const cookie = cookieOf(https)!;
    expect((await core.as(null, "/api/auth/me", { headers: { cookie } })).status).toBe(200);

    const forced = track(await makeAccounts({ env: { COOKIE_SECURE: "true" } }));
    expect((await login(forced, "admin", ADMIN_PASSWORD)).headers.getSetCookie()[0]).toContain(`${COOKIE_HOST}=`);
    const never = track(await makeAccounts({ env: { COOKIE_SECURE: "false" } }));
    expect((await login(never, "admin", ADMIN_PASSWORD, { "x-forwarded-proto": "https", origin: ORIGIN })).headers.getSetCookie()[0]).not.toContain("Secure");
  });

  test("sessions: list, revoke one, logout everywhere, max 10 per user, sliding expiry, disabled users lose access immediately", async () => {
    let now = 1_700_000_000_000;
    const core = track(await makeAccounts({ now: () => now }));
    await seedUsers(core);
    const a = await login(core, "alice", PASSWORD, { "user-agent": "UA-one" });
    const b = await login(core, "alice", PASSWORD, { "user-agent": "UA-two" });
    const [ca, cb] = [cookieOf(a)!, cookieOf(b)!];
    const list = await (await core.as(null, "/api/auth/sessions", { headers: { cookie: ca } })).json();
    expect(list).toHaveLength(2);
    expect(list.find((s: { current: boolean }) => s.current)).toMatchObject({ userAgent: "UA-one" });
    const other = list.find((s: { current: boolean }) => !s.current);
    expect(JSON.stringify(list)).not.toContain(ca.split("=")[1]!);

    // sliding: a request after > 5 min pushes the expiry out
    const before = list.find((s: { current: boolean }) => s.current).expiresAt;
    now += 10 * 60_000;
    await core.as(null, "/api/auth/me", { headers: { cookie: ca } });
    const after = (await (await core.as(null, "/api/auth/sessions", { headers: { cookie: ca } })).json()).find((s: { current: boolean }) => s.current).expiresAt;
    expect(after - before).toBe(10 * 60_000);
    // idle for 31 days: expired
    now += 31 * 24 * 3600_000;
    expect((await core.as(null, "/api/auth/me", { headers: { cookie: ca } })).status).toBe(401);
    now -= 31 * 24 * 3600_000;

    expect((await core.as(null, `/api/auth/sessions/${other.id}`, { method: "DELETE", headers: { cookie: ca } })).status).toBe(200);
    expect((await core.as(null, "/api/auth/me", { headers: { cookie: cb } })).status).toBe(401);
    expect((await core.as(null, "/api/auth/sessions/nope", { method: "DELETE", headers: { cookie: ca } })).status).toBe(404);
    // someone else's session id is not revocable
    const bob = cookieOf(await login(core, "vic", PASSWORD))!;
    const vicSession = (await (await core.as(null, "/api/auth/sessions", { headers: { cookie: bob } })).json())[0].id;
    expect((await core.as(null, `/api/auth/sessions/${vicSession}`, { method: "DELETE", headers: { cookie: ca } })).status).toBe(404);

    for (let i = 0; i < 12; i++) now += 1000, await login(core, "eve", PASSWORD);
    expect(core.auth.sessions.list(core.ids.eve!)).toHaveLength(10);

    // disabled: existing sessions stop working at once, login refused with the generic message
    core.auth.users.setDisabled(core.ids.vic!, true);
    expect((await core.as(null, "/api/auth/me", { headers: { cookie: bob } })).status).toBe(401);
    expect((await login(core, "vic", PASSWORD)).status).toBe(401);

    const all = await core.as(null, "/api/auth/logout-all", { method: "POST", headers: { cookie: ca } });
    expect(await all.json()).toMatchObject({ ok: true, revoked: 1 });
    expect((await core.as(null, "/api/auth/me", { headers: { cookie: ca } })).status).toBe(401);
  });

  test("rate limit and exponential lockout; success while locked is refused; audit entries", async () => {
    let now = 1_700_000_000_000;
    const core = track(await makeAccounts({ now: () => now }));
    const h = { "x-forwarded-for": "203.0.113.9" };
    for (let i = 0; i < 9; i++) expect((await login(core, "admin", `wrong-password-${i}`, h)).status).toBe(401);
    const tenth = await login(core, "admin", "wrong-password-x", h);
    expect(tenth.status).toBe(401); // the failure that starts the lock
    const locked = await login(core, "admin", ADMIN_PASSWORD, h);
    expect(locked.status).toBe(429);
    expect((await locked.json()).error.code).toBe("too_many_attempts");
    expect(Number(locked.headers.get("retry-after"))).toBeGreaterThan(0);
    // another IP is not affected
    expect((await login(core, "admin", ADMIN_PASSWORD, { "x-forwarded-for": "203.0.113.10" })).status).toBe(200);
    // after the lock expired a correct password works again; one more failure doubles the lock
    now += 61_000;
    expect((await login(core, "admin", "wrong-again-1", h)).status).toBe(401);
    expect((await login(core, "admin", ADMIN_PASSWORD, h)).status).toBe(429);
    now += 61_000;
    expect((await login(core, "admin", ADMIN_PASSWORD, h)).status).toBe(429); // 2 min lock now
    now += 62_000;
    expect((await login(core, "admin", ADMIN_PASSWORD, h)).status).toBe(200);
    const kinds = core.auth.audit.list({ limit: 1000 }).map((e) => e.kind);
    expect(kinds).toContain("lockout");
    expect(kinds).toContain("login_blocked");
  });

  test("unknown user and wrong password take the same path (a dummy hash is verified)", async () => {
    const core = track(await makeAccounts({ env: {} }));
    let dummyCalls = 0;
    const orig = core.auth.passwords.verifyDummy.bind(core.auth.passwords);
    core.auth.passwords.verifyDummy = async (p: string) => { dummyCalls++; return orig(p); };
    await login(core, "ghost", "whatever-whatever");
    expect(dummyCalls).toBe(1);
  });
});

describe("passwords", () => {
  test("policy: 10+ chars, denylist, not the username, not unchanged", () => {
    expect(checkPassword("short")?.code).toBe("too_short");
    expect(checkPassword("123456789")?.code).toBe("too_short");
    expect(checkPassword("1234567890")?.code).toBe("too_common");
    expect(checkPassword("Password123")?.code).toBe("too_common");
    expect(checkPassword("aaaaaaaaaaaa")?.code).toBe("too_common");
    expect(checkPassword("alice.wonder", { username: "Alice.Wonder" })?.code).toBe("same_as_username");
    expect(checkPassword("same-as-before", { current: "same-as-before" })?.code).toBe("same_as_current");
    expect(checkPassword("x".repeat(300))?.code).toBe("too_long");
    expect(checkPassword("correct horse")).toBeNull();
    expect(checkPassword("ünïcödé-pässwörd")).toBeNull();
  });

  test("change-password: wrong current is refused (and counted), new one applies, other sessions end, hashes are argon2id", async () => {
    const core = track(await makeAccounts());
    await seedUsers(core);
    const c1 = cookieOf(await login(core, "alice", PASSWORD))!;
    const c2 = cookieOf(await login(core, "alice", PASSWORD))!;
    const wrong = await core.as(null, "/api/auth/change-password", { json: { currentPassword: "not-my-password", newPassword: "some-fresh-secret" }, headers: { cookie: c1 } });
    expect(wrong.status).toBe(403);
    expect((await wrong.json()).error.code).toBe("invalid_credentials");
    expect((await core.as(null, "/api/auth/change-password", { json: { currentPassword: PASSWORD, newPassword: PASSWORD }, headers: { cookie: c1 } })).status).toBe(400);
    const ok = await core.as(null, "/api/auth/change-password", { json: { currentPassword: PASSWORD, newPassword: "some-fresh-secret" }, headers: { cookie: c1 } });
    expect(ok.status).toBe(200);
    expect((await core.as(null, "/api/auth/me", { headers: { cookie: c2 } })).status).toBe(401); // other sessions revoked
    expect((await core.as(null, "/api/auth/me", { headers: { cookie: c1 } })).status).toBe(200); // this one stays
    expect((await login(core, "alice", PASSWORD)).status).toBe(401);
    expect((await login(core, "alice", "some-fresh-secret")).status).toBe(200);
    expect(core.auth.users.byUsername("alice")!.password_hash.startsWith("$argon2id$")).toBe(true);
    expect(core.auth.audit.list().map((e) => e.kind)).toContain("password_change");
    expect((await core.as(null, "/api/auth/change-password", { json: { currentPassword: "a", newPassword: "b" } })).status).toBe(401);
  });
});

describe("auth/config and mode switch", () => {
  test("none mode: config says so, account endpoints are 404 auth_disabled, nothing is guarded", async () => {
    const core = track(await makeCore());
    expect(await (await core.app.request("/api/auth/config")).json()).toMatchObject({ mode: "none", setupRequired: false, guestEditLinks: false });
    const r = await core.app.request("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "a", password: "b" }) });
    expect(r.status).toBe(404);
    expect((await r.json()).error.code).toBe("auth_disabled");
    expect((await core.app.request("/api/projects")).status).toBe(200);
    expect(core.auth.users.count()).toBe(0); // no bootstrap in none mode
    const access = await core.app.request("/api/projects/nope/access");
    expect(access.status).toBe(404);
  });
});

describe("admin CLI", () => {
  test("reset-password prints a temporary password, forces a change, ends sessions and clears lockouts", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tc-cli-"));
    const blobs = new MemoryBlobStore();
    try {
      const core = track(await makeAccounts({ dir, blobs }));
      const cookie = core.cookieFor("admin");
      core.auth.limiter.fail("iu:1.2.3.4|admin", 1);
      core.cleanup();
      const run = async (...args: string[]) => {
        const p = Bun.spawn(["bun", "run", "admin", ...args], { cwd: join(import.meta.dir, "../../.."), env: { ...process.env, DATA_DIR: dir, LOG_SILENT: "1" }, stdout: "pipe", stderr: "pipe" });
        return { code: await p.exited, out: await new Response(p.stdout).text(), err: await new Response(p.stderr).text() };
      };
      expect((await run("reset-password", "nobody")).code).toBe(1);
      expect((await run()).code).toBe(2);
      const r = await run("reset-password", "admin"); // from the repo root: the root package.json script
      expect(r.code).toBe(0);
      const pw = /: ([a-z0-9]{4}(?:-[a-z0-9]{4}){3})\n/.exec(r.out)?.[1];
      expect(pw).toBeTruthy();
      const again = track(await makeAccounts({ dir, blobs }));
      const u = again.auth.users.byUsername("admin")!;
      expect(u.must_change_password).toBe(1);
      expect(await Bun.password.verify(pw!, u.password_hash)).toBe(true);
      expect(again.auth.sessions.resolve(cookie.split("=")[1]!)).toBeNull();
      expect(again.auth.limiter.check("iu:1.2.3.4|admin").allowed).toBe(true);
      expect(again.auth.audit.list().map((e) => e.kind)).toContain("password_reset_cli");
      // a reset admin can log in with it and is asked to change it (per-user restriction, not instance setup)
      const res = await login(again, "admin", pw!);
      expect(await res.json()).toMatchObject({ mustChangePassword: true, setupRequired: false });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);
});

describe("admin user management", () => {
  const admin = (core: AccountsCore, path: string, init: Parameters<AccountsCore["as"]>[2] = {}) => core.as("admin", path, init);

  test("create (temporary or chosen password), list, update, reset, delete; everything audited", async () => {
    const core = track(await makeAccounts());
    await seedUsers(core);
    const made = await admin(core, "/api/admin/users", { json: { username: "newbie", displayName: "New Bie", role: "user" } });
    expect(made.status).toBe(201);
    const body = await made.json();
    expect(body.user).toMatchObject({ username: "newbie", displayName: "New Bie", role: "user", mustChangePassword: true, disabled: false, projectCount: 0 });
    expect(JSON.stringify(body.user)).not.toContain("hash");
    expect(body.temporaryPassword).toMatch(/^[a-z0-9]{4}(-[a-z0-9]{4}){3}$/);
    // the temporary password works once and forces a change
    const first = await login(core, "newbie", body.temporaryPassword);
    expect(await first.json()).toMatchObject({ mustChangePassword: true });
    expect((await core.as(null, "/api/projects", { headers: { cookie: cookieOf(first)! } })).status).toBe(403);

    const chosen = await admin(core, "/api/admin/users", { json: { username: "Chosen", password: "a-very-long-password", role: "admin" } });
    const cb = await chosen.json();
    expect(cb.temporaryPassword).toBeUndefined();
    expect(cb.user).toMatchObject({ role: "admin", mustChangePassword: false });
    expect((await login(core, "chosen", "a-very-long-password")).status).toBe(200);
    expect((await admin(core, "/api/admin/users", { json: { username: "x", password: "short" } })).status).toBe(400);
    expect((await admin(core, "/api/admin/users", { json: { username: "NEWBIE" } })).status).toBe(409); // case-insensitive uniqueness
    expect((await admin(core, "/api/admin/users", { json: { username: "bad name!" } })).status).toBe(400);

    const list = await (await admin(core, "/api/admin/users")).json();
    expect(list.map((u: { username: string }) => u.username)).toEqual(expect.arrayContaining(["admin", "alice", "newbie", "Chosen"]));

    const id = body.user.id;
    const patch = await admin(core, `/api/admin/users/${id}`, { method: "PATCH", json: { disabled: true, displayName: "Nb", storageQuotaBytes: 5000, maxProjects: 3, role: "admin" } });
    expect(await patch.json()).toMatchObject({ disabled: true, displayName: "Nb", storageQuotaBytes: 5000, maxProjects: 3, role: "admin" });
    expect((await core.as(null, "/api/auth/me", { headers: { cookie: cookieOf(first)! } })).status).toBe(401); // sessions ended
    expect((await login(core, "newbie", body.temporaryPassword)).status).toBe(401);
    await admin(core, `/api/admin/users/${id}`, { method: "PATCH", json: { disabled: false } });

    const reset = await (await admin(core, `/api/admin/users/${id}/reset-password`, { method: "POST" })).json();
    expect((await login(core, "newbie", reset.temporaryPassword)).status).toBe(200);
    expect(core.auth.users.byId(id)!.must_change_password).toBe(1);

    expect((await admin(core, `/api/admin/users/${id}`, { method: "DELETE" })).status).toBe(200);
    expect((await admin(core, `/api/admin/users/${id}`, { method: "DELETE" })).status).toBe(404);
    expect(core.auth.users.byId(id)).toBeNull();
    const kinds = core.auth.audit.list({ limit: 200 }).map((e) => e.kind);
    expect(kinds).toEqual(expect.arrayContaining(["user_create", "user_update", "password_reset", "user_delete"]));
    expect(JSON.stringify(core.auth.audit.list({ limit: 200 }))).not.toContain(reset.temporaryPassword);
  });

  test("safety rails: last admin, self, users who own projects (transferTo)", async () => {
    const core = track(await makeAccounts());
    await seedUsers(core);
    const adminId = core.ids.admin!;
    expect((await admin(core, `/api/admin/users/${adminId}`, { method: "PATCH", json: { disabled: true } })).status).toBe(409);
    expect((await admin(core, `/api/admin/users/${adminId}`, { method: "PATCH", json: { role: "user" } })).status).toBe(409);
    expect((await admin(core, `/api/admin/users/${adminId}`, { method: "DELETE" })).status).toBe(409);
    const p = await core.store.createProject({ name: "alice's", ownerId: core.ids.alice });
    core.auth.access.setMember(p.id, core.ids.eve!, "editor", null, Date.now());
    const refused = await admin(core, `/api/admin/users/${core.ids.alice}`, { method: "DELETE" });
    expect(refused.status).toBe(409);
    expect((await refused.json()).error.code).toBe("owns_projects");
    expect((await admin(core, `/api/admin/users/${core.ids.alice}?transferTo=${core.ids.dan}`, { method: "DELETE" })).status).toBe(200); // dan is enabled
    expect(core.auth.access.ownerOf(p.id)).toBe(core.ids.dan!);
    expect(core.auth.users.byUsername("alice")).toBeNull();
    // transferring to the new owner drops their old membership row; a second admin lifts the last-admin rail
    core.auth.access.setMember(p.id, core.ids.vic!, "viewer", null, Date.now());
    const second = await (await admin(core, "/api/admin/users", { json: { username: "root2", role: "admin", password: "another-long-password" } })).json();
    expect((await admin(core, `/api/admin/users/${adminId}`, { method: "PATCH", json: { disabled: true } })).status).toBe(200);
    expect(second.user.role).toBe("admin");
  });
});

describe("database upgrade", () => {
  test("a pre-accounts database (migrations 1-3, with projects) upgrades; its projects go to the admin", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tc-upgrade-"));
    try {
      const old = new Database(join(dir, "typst-collab.db"), { create: true, strict: true });
      migrate(old, 3);
      expect((old.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(3);
      old.query("INSERT INTO projects (id, name, created_at, updated_at, main_file, file_count) VALUES ('legacy0001', 'Legacy', 1, 2, 'main.typ', 0)").run();
      old.close();
      const core = track(await makeAccounts({ dir }));
      expect(core.auth.access.ownerOf("legacy0001")).toBe(core.ids.admin!);
      expect((await (await core.as("admin", "/api/projects")).json()).map((p: { id: string }) => p.id)).toContain("legacy0001");
      expect((core.db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBeGreaterThanOrEqual(4);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("admin CLI: create-user and list-users", () => {
  test("creates accounts (temporary or given password) and lists them", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tc-cli2-"));
    const blobs = new MemoryBlobStore();
    try {
      track(await makeAccounts({ dir, blobs })).cleanup();
      const run = async (...args: string[]) => {
        const p = Bun.spawn(["bun", "run", "admin", ...args], { cwd: join(import.meta.dir, "../../.."), env: { ...process.env, DATA_DIR: dir, LOG_SILENT: "1" }, stdout: "pipe", stderr: "pipe" });
        return { code: await p.exited, out: await new Response(p.stdout).text(), err: await new Response(p.stderr).text() };
      };
      const a = await run("create-user", "carol");
      expect(a.code).toBe(0);
      // no administrator yet in an empty database: a plain first account would leave the instance unmanageable
      const emptyDir = mkdtempSync(join(tmpdir(), "tc-cli3-"));
      try {
        const p = Bun.spawn(["bun", "run", "admin", "create-user", "first"], { cwd: join(import.meta.dir, "../../.."), env: { ...process.env, DATA_DIR: emptyDir, LOG_SILENT: "1" }, stdout: "pipe", stderr: "pipe" });
        expect(await p.exited).toBe(1);
        expect(await new Response(p.stderr).text()).toContain("--admin");
      } finally { rmSync(emptyDir, { recursive: true, force: true }); }
      const temp = /Temporary password: ([a-z0-9-]+)/.exec(a.out)?.[1];
      expect(temp).toBeTruthy();
      const b = await run("create-user", "dave", "--admin", "--password", "a-long-enough-password", "--name", "Dave D");
      expect(b.code).toBe(0);
      expect(b.out).not.toContain("Temporary password");
      expect((await run("create-user", "carol")).code).toBe(1);
      expect((await run("create-user", "weak", "--password", "short")).code).toBe(1);
      expect((await run("create-user")).code).toBe(2);
      expect((await run("create-user", "x", "--bogus")).code).toBe(2);
      const list = await run("list-users");
      expect(list.out).toMatch(/admin\s+admin\s+enabled/);
      expect(list.out).toMatch(/carol\s+user\s+enabled\s+must-change-password/);
      expect(list.out).toMatch(/dave\s+admin\s+enabled\s*$/m);
      const again = track(await makeAccounts({ dir, blobs }));
      expect(again.auth.users.byUsername("dave")).toMatchObject({ display_name: "Dave D", role: "admin", must_change_password: 0 });
      expect(await Bun.password.verify(temp!, again.auth.users.byUsername("carol")!.password_hash)).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);
});
