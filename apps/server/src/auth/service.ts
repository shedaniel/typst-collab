import type { Database } from "bun:sqlite";
import type { AuthConfigInfo, AuthMe, ClientIdentity, ProjectAuthFields, ProjectSummary } from "@typst-collab/shared";
import { AppError, ValidationError } from "../core/errors";
import { identityFromRequest as legacyIdentity } from "../core/identity";
import { log } from "../core/log";
import { AuditLog } from "./audit";
import { authorize } from "./authorize";
import { readSessionCookie } from "./cookies";
import { AttemptLimiter } from "./limiter";
import { checkPassword, Passwords } from "./passwords";
import { clientIp, cookieSecure } from "./request";
import { ProjectAccessRepo, type RoleInfo } from "./roles";
import { SessionsRepo, SESSION_TTL_MS } from "./sessions";
import { hashToken } from "./tokens";
import { Settings } from "./settings";
import type { Action, AuthConfig, Decision, Principal, Resource } from "./types";
import { toAuthUser, UsersRepo, type UserRow } from "./users";

export const LOGIN_MAX_PER_USER_IP = 10;
export const LOGIN_MAX_PER_IP = 60;
const MAX_USERNAME = 64;
const MAX_PASSWORD_INPUT = 1024;

export interface AuthServiceOptions {
  db: Database;
  config: AuthConfig;
  publicUrl: string | null;
  version: string;
  /** Test hook. */
  now?: () => number;
}

/** A session cookie the middleware must (re)send with the current response. */
export interface PendingCookie { token: string; expiresAt: number }

export class AuthService {
  readonly config: AuthConfig;
  readonly mode: AuthConfig["mode"];
  readonly publicUrl: string | null;
  readonly version: string;
  readonly now: () => number;
  readonly users: UsersRepo;
  readonly sessions: SessionsRepo;
  readonly audit: AuditLog;
  readonly limiter: AttemptLimiter;
  readonly access: ProjectAccessRepo;
  readonly settings: Settings;
  readonly passwords: Passwords;
  private principals = new WeakMap<Request, Principal>();
  private cookies = new WeakMap<Request, PendingCookie>();

  constructor(o: AuthServiceOptions) {
    this.config = o.config;
    this.mode = o.config.mode;
    this.publicUrl = o.publicUrl;
    this.version = o.version;
    this.now = o.now ?? Date.now;
    this.users = new UsersRepo(o.db);
    this.sessions = new SessionsRepo(o.db, this.now);
    this.audit = new AuditLog(o.db, this.now);
    this.limiter = new AttemptLimiter(o.db, this.now);
    this.access = new ProjectAccessRepo(o.db);
    this.settings = new Settings(o.db);
    this.passwords = new Passwords(o.config.hashCost);
  }

  // ------------------------------------------------------------------ startup

  /** Housekeeping timers (unref'd); returns a stop function. */
  startMaintenance(): () => void {
    const run = () => { try { this.sessions.prune(); this.audit.prune(); this.limiter.prune(); } catch (e) { log.warn("auth maintenance failed", { error: e }); } };
    run();
    const t = setInterval(run, 3600_000);
    t.unref?.();
    return () => clearInterval(t);
  }

  /**
   * First start in `accounts` mode: create the admin (default `admin`/`admin` + setup state, or ADMIN_USERNAME/ADMIN_PASSWORD) and give
   * every ownerless project to the first admin. Safe to run on every start: an existing user is never touched.
   */
  async bootstrap(): Promise<void> {
    if (this.mode !== "accounts") return;
    if (this.users.count() === 0) {
      const { adminUsername, adminPassword } = this.config;
      const isDefault = adminPassword === null;
      if (!isDefault) {
        const problem = checkPassword(adminPassword);
        if (problem) throw new Error(`ADMIN_PASSWORD rejected: ${problem.message}`);
      }
      const hash = await this.passwords.hash(adminPassword ?? "admin");
      const admin = this.users.create({ username: adminUsername, passwordHash: hash, role: "admin", mustChangePassword: isDefault }, this.now());
      if (isDefault) this.settings.set("setup_pending", admin.id); // setup ends when THIS account's default password is replaced
      this.audit.log({ kind: "bootstrap_admin", actorUserId: admin.id, target: admin.username, detail: { defaultPassword: isDefault } });
      log.info(isDefault
        ? `created the administrator account "${adminUsername}" with the default password "admin"; it must be changed at first sign-in (the instance is locked down until then)`
        : `created the administrator account "${adminUsername}" from ADMIN_USERNAME/ADMIN_PASSWORD`);
    }
    const admin = this.users.firstAdmin();
    if (admin) {
      const n = this.access.adoptOrphans(admin.id);
      if (n > 0) {
        this.audit.log({ kind: "adopt_projects", actorUserId: admin.id, target: admin.username, detail: { count: n } });
        log.info(`assigned ${n} ownerless project(s) to "${admin.username}"`);
      }
    }
  }

  /** The instance still runs on the default admin password: only login / change-password / logout / config work. */
  setupRequired(): boolean { return this.mode === "accounts" && !!this.settings.get("setup_pending"); }

  /**
   * Setup state is tied to the bootstrap administrator (the account created with the well-known default password). It ends only when that
   * account's password is replaced (own change, CLI/admin reset) or the account is disabled/deleted: a second admin created meanwhile cannot lift it.
   * (A legacy value `true` means "the first admin".)
   */
  clearSetupFor(userId: string) {
    const v = this.settings.get("setup_pending");
    if (!v) return;
    const bootstrapId = v === true ? this.users.firstAdmin()?.id : v;
    if (bootstrapId === userId || !this.users.byId(String(bootstrapId))) this.settings.set("setup_pending", false);
  }

  configInfo(): AuthConfigInfo {
    const accounts = this.mode === "accounts";
    return {
      mode: this.mode,
      registration: this.config.registration,
      setupRequired: this.setupRequired(),
      guestEditLinks: accounts && this.config.allowGuestEditLinks,
      showIps: this.config.showIps,
      version: this.version,
    };
  }

  // ------------------------------------------------------------------ principals

  clientIp = (req: Request, server?: unknown) => clientIp(req, server, this.config);
  secureCookies = (req: Request) => cookieSecure(req, this.config, this.publicUrl);

  private ipForIdentity = (ip: string | undefined) => (this.config.showIps === "everyone" ? ip : undefined);

  private userPrincipal(u: UserRow, ip: string | undefined, sessionKey: string): Principal {
    const identity: ClientIdentity = { name: u.display_name, icon: u.icon, color: u.color, kind: "human", userId: u.id, ...(this.ipForIdentity(ip) ? { ip: this.ipForIdentity(ip) } : {}) };
    const restricted = this.setupRequired() ? "setup_required" : u.must_change_password ? "password_change_required" : undefined;
    return { kind: "user", userId: u.id, username: u.username, role: u.role, isAdmin: u.role === "admin", name: u.display_name, ip, identity, sessionKey, ...(restricted ? { restricted } : {}) };
  }

  private anonymous(ip: string | undefined): Principal {
    const identity: ClientIdentity = { name: "Anonymous", icon: "owl", color: "#6b7280", kind: "human", ...(this.ipForIdentity(ip) ? { ip: this.ipForIdentity(ip) } : {}) };
    return { kind: "anonymous", role: null, isAdmin: false, name: identity.name, ip, identity, ...(this.setupRequired() ? { restricted: "setup_required" as const } : {}) };
  }

  /** The caller of this request (computed once per request; the same `Request` object always yields the same principal). */
  principalOf(req: Request, server?: unknown): Principal {
    const cached = this.principals.get(req);
    if (cached) return cached;
    const ip = this.clientIp(req, server);
    let p: Principal;
    if (this.mode === "none") {
      // Legacy: identity from X-Collab-* headers, full rights.
      const identity = legacyIdentity(req, server);
      if (this.config.showIps !== "everyone") delete identity.ip;
      p = { kind: "anonymous-none", role: "admin", isAdmin: true, name: identity.name, ip, identity };
    } else {
      const token = readSessionCookie(req.headers.get("cookie"));
      const s = token ? this.sessions.resolve(token) : null;
      const user = s ? this.users.byId(s.userId) : null;
      if (s && user && !user.disabled) {
        p = this.userPrincipal(user, ip, s.idHash);
        if (s.refreshCookie && token) this.cookies.set(req, { token, expiresAt: s.expiresAt });
      } else p = this.anonymous(ip);
    }
    this.principals.set(req, p);
    return p;
  }

  pendingCookie(req: Request): PendingCookie | undefined { return this.cookies.get(req); }

  /** Re-check a long-lived connection's principal against the database (session revoked? user disabled? role changed?). */
  refresh(p: Principal, req?: Request): Principal {
    if (this.mode === "none") return p;
    if (p.kind !== "user" || !p.sessionKey) return this.setupRequired() ? { ...p, restricted: "setup_required" } : p;
    const s = this.sessions.resolveHash(p.sessionKey, false);
    const user = s ? this.users.byId(s.userId) : null;
    if (!s || !user || user.disabled) return this.anonymous(p.ip);
    void req;
    return this.userPrincipal(user, p.ip, s.idHash);
  }

  // ------------------------------------------------------------------ decisions

  roleOf = (p: Principal, projectId: string): RoleInfo | null => this.access.projectRole(p, projectId);

  /** The single decision point (see `authorize.ts`). */
  authorize = (p: Principal, action: Action, resource: Resource = {}, opts: { allowRestricted?: boolean } = {}): Decision =>
    authorize({ mode: this.mode, roleOf: this.roleOf }, p, action, resource, opts);

  /** Like `authorize`, throwing the matching HTTP error. Returns the project role on success. */
  require(p: Principal, action: Action, projectId?: string, opts: { allowRestricted?: boolean } = {}): Decision & { ok: true } {
    const d = this.authorize(p, action, projectId ? { projectId } : {}, opts);
    if (!d.ok) throw new AppError(d.status, d.code, d.message);
    return d;
  }

  /** `accounts` mode: add owner/role fields to project summaries for this caller (`none` mode: unchanged). */
  decorate<T extends ProjectSummary>(projects: T[], p: Principal, roles = this.mode === "none" ? undefined : this.access.accessible(p)): (T & Partial<ProjectAuthFields>)[] {
    if (!roles) return projects;
    const names = new Map<string, string | null>();
    const nameOf = (id: string | null) => {
      if (!id) return null;
      if (!names.has(id)) names.set(id, this.users.byId(id)?.display_name ?? null);
      return names.get(id)!;
    };
    return projects.map((x) => {
      const r = roles.get(x.id);
      const ownerId = r ? r.ownerId : this.access.ownerOf(x.id) ?? null;
      return { ...x, ownerId, ownerName: nameOf(ownerId), role: r?.role ?? "viewer", ...(r?.viaAdmin ? { viaAdmin: true } : {}) };
    });
  }

  /** The projects `p` may see, decorated (`none` mode: all, unchanged). */
  visible<T extends ProjectSummary>(projects: T[], p: Principal): (T & Partial<ProjectAuthFields>)[] {
    if (this.mode === "none") return projects;
    const roles = this.access.accessible(p);
    return this.decorate(projects.filter((x) => roles.has(x.id)), p, roles);
  }

  /** Who may see IP addresses of other people. */
  canSeeIps(p: Principal): boolean {
    return this.config.showIps === "everyone" || (this.config.showIps === "admins" && p.isAdmin);
  }

  // ------------------------------------------------------------------ account operations

  async login(input: { username: unknown; password: unknown }, ctx: { ip?: string; userAgent?: string | null }): Promise<{ user: UserRow; token: string; expiresAt: number }> {
    const username = typeof input.username === "string" ? input.username.trim() : "";
    const password = typeof input.password === "string" ? input.password : "";
    if (!username || !password) throw new ValidationError("username and password are required");
    const ip = ctx.ip ?? "unknown";
    const lname = username.slice(0, MAX_USERNAME).toLowerCase();
    const k1 = `iu:${ip}|${lname}`, k2 = `ip:${ip}`;
    for (const k of [k1, k2]) {
      const g = this.limiter.check(k);
      if (!g.allowed) {
        this.audit.log({ kind: "login_blocked", ip: ctx.ip, target: lname });
        throw new AppError(429, "too_many_attempts", `Too many failed sign-in attempts. Try again in ${formatWait(g.retryAfterSec)}.`, { retryAfterSec: g.retryAfterSec });
      }
    }
    const user = username.length <= MAX_USERNAME ? this.users.byUsername(username) : null;
    let ok = false;
    if (!user || password.length > MAX_PASSWORD_INPUT) await this.passwords.verifyDummy(password.slice(0, MAX_PASSWORD_INPUT));
    else ok = await this.passwords.verify(password, user.password_hash);
    if (!ok || !user || user.disabled) {
      this.audit.log({ kind: "login_fail", actorUserId: user?.id ?? null, ip: ctx.ip, target: lname, detail: { reason: !user ? "unknown_user" : user.disabled && ok ? "disabled" : "bad_password" } });
      const lock = this.limiter.fail(k1, LOGIN_MAX_PER_USER_IP);
      const lockIp = this.limiter.fail(k2, LOGIN_MAX_PER_IP);
      const started = lock ?? lockIp;
      if (started) this.audit.log({ kind: "lockout", ip: ctx.ip, target: lname, detail: { seconds: started } });
      throw new AppError(401, "invalid_credentials", "Invalid username or password.");
    }
    this.limiter.clear(k1);
    const s = this.sessions.create(user.id, { ip: ctx.ip, userAgent: ctx.userAgent });
    this.users.touchLogin(user.id, this.now());
    this.audit.log({ kind: "login_ok", actorUserId: user.id, ip: ctx.ip, target: user.username });
    return { user: this.users.byId(user.id)!, token: s.token, expiresAt: s.expiresAt };
  }

  logout(req: Request, ip?: string): void {
    const token = readSessionCookie(req.headers.get("cookie"));
    if (!token) return;
    const s = this.sessions.resolveHash(hashOf(token), false);
    this.sessions.deleteHash(hashOf(token));
    if (s) this.audit.log({ kind: "logout", actorUserId: s.userId, ip });
  }

  async changePassword(p: Principal, input: { currentPassword: unknown; newPassword: unknown }): Promise<UserRow> {
    if (p.kind !== "user" || !p.userId) throw new AppError(401, "unauthenticated", "Sign in to continue.");
    const current = typeof input.currentPassword === "string" ? input.currentPassword : "";
    const next = typeof input.newPassword === "string" ? input.newPassword : "";
    if (!current || !next) throw new ValidationError("currentPassword and newPassword are required");
    const user = this.users.byId(p.userId);
    if (!user) throw new AppError(401, "unauthenticated", "Sign in to continue.");
    const key = `cp:${user.id}`;
    const gate = this.limiter.check(key);
    if (!gate.allowed) throw new AppError(429, "too_many_attempts", `Too many failed attempts. Try again in ${formatWait(gate.retryAfterSec)}.`, { retryAfterSec: gate.retryAfterSec });
    if (current.length > MAX_PASSWORD_INPUT || !(await this.passwords.verify(current, user.password_hash))) {
      this.audit.log({ kind: "password_change_fail", actorUserId: user.id, ip: p.ip });
      const lock = this.limiter.fail(key, LOGIN_MAX_PER_USER_IP);
      if (lock) this.audit.log({ kind: "lockout", actorUserId: user.id, ip: p.ip, target: user.username, detail: { seconds: lock, via: "change-password" } });
      throw new AppError(403, "invalid_credentials", "The current password is not correct.");
    }
    const problem = checkPassword(next, { username: user.username, current });
    if (problem) throw new AppError(400, "weak_password", problem.message, { reason: problem.code });
    this.users.setPassword(user.id, await this.passwords.hash(next), false);
    this.limiter.clear(key);
    this.clearSetupFor(user.id);
    const revoked = this.sessions.deleteAll(user.id, p.sessionKey);
    this.audit.log({ kind: "password_change", actorUserId: user.id, ip: p.ip, detail: { revokedSessions: revoked } });
    return this.users.byId(user.id)!;
  }

  me(p: Principal): AuthMe {
    const user = p.userId ? this.users.byId(p.userId) : null;
    if (!user) throw new AppError(401, "unauthenticated", "Sign in to continue.");
    return { user: toAuthUser(user), mustChangePassword: user.must_change_password === 1, setupRequired: this.setupRequired() };
  }

  /** Admin CLI / admin API: set a temporary password, force a change, revoke sessions, clear lockouts. */
  async resetPassword(username: string, password: string, actor?: { actorUserId?: string | null; ip?: string }): Promise<UserRow | null> {
    const user = this.users.byUsername(username);
    if (!user) return null;
    this.users.setPassword(user.id, await this.passwords.hash(password), true);
    this.sessions.deleteAll(user.id);
    this.clearSetupFor(user.id);
    this.limiter.clearMatching(`%|${user.username.toLowerCase()}`);
    this.limiter.clear(`cp:${user.id}`);
    this.audit.log(actor ? { kind: "password_reset", actorUserId: actor.actorUserId, ip: actor.ip, target: user.username } : { kind: "password_reset_cli", actorUserId: user.id, target: user.username });
    return this.users.byId(user.id);
  }

  sessionTtlSec = Math.floor(SESSION_TTL_MS / 1000);
}

const hashOf = hashToken;

function formatWait(sec: number): string {
  if (sec < 90) return `${sec} second${sec === 1 ? "" : "s"}`;
  if (sec < 5400) return `${Math.ceil(sec / 60)} minutes`;
  return `${Math.ceil(sec / 3600)} hours`;
}
