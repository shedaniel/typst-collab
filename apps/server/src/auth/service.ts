import type { Database } from "bun:sqlite";
import { AVATAR_ICONS, IDENTITY_COLORS, type AdminSettings, type AdminSettingsInfo, type AuthConfigInfo, type AuthMe, type ClientIdentity, type MemberRole, type ProjectAuthFields, type ProjectSummary, type RegistrationMode } from "@typst-collab/shared";
import { AppError, ValidationError } from "../core/errors";
import { identityFromRequest as legacyIdentity } from "../core/identity";
import { log } from "../core/log";
import { AuditLog } from "./audit";
import { authorize } from "./authorize";
import { readSessionCookie } from "./cookies";
import { AttemptLimiter, IP_LOCK_CAP_MS, USER_LOCK_CAP_MS } from "./limiter";
import { checkPassword, Passwords } from "./passwords";
import { clientIp, cookieSecure } from "./request";
import { ProjectAccessRepo, type RoleInfo } from "./roles";
import { RateWindow } from "./ratelimit";
import { SessionsRepo, SESSION_TTL_MS, shortId, type ResolvedSession } from "./sessions";
import { InvitesRepo } from "./invites";
import { SharesRepo } from "./shares";
import { Limits } from "./limits";
import { accountAgentIdentity } from "./agents";
import { TokensRepo, TOKEN_PREFIX } from "./tokens-repo";
import { hashToken } from "./tokens";
import { Settings } from "./settings";
import { ExportLinks } from "./export-links";
import type { Action, AuthConfig, Decision, Principal, Resource } from "./types";
import { toAuthUser, UsersRepo, type UserRow } from "./users";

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
  readonly db: Database;
  readonly users: UsersRepo;
  readonly sessions: SessionsRepo;
  readonly audit: AuditLog;
  readonly limiter: AttemptLimiter;
  readonly access: ProjectAccessRepo;
  readonly settings: Settings;
  readonly passwords: Passwords;
  readonly shares: SharesRepo;
  readonly invites: InvitesRepo;
  /** In-memory windows for cheap public endpoints (link resolve, register, lookup). */
  readonly rates: RateWindow;
  /** Quotas, limits and connection caps (`auth/limits.ts`). */
  readonly limits: Limits;
  readonly tokens: TokensRepo;
  /** Signed, expiring download links for MCP agents (`export_pdf`). */
  readonly exportLinks: ExportLinks;
  private accessListeners = new Set<() => void>();
  private principals = new WeakMap<Request, Principal>();
  private cookies = new WeakMap<Request, PendingCookie>();

  constructor(o: AuthServiceOptions) {
    this.db = o.db;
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
    this.shares = new SharesRepo(o.db, this.now);
    this.invites = new InvitesRepo(o.db, this.now);
    this.rates = new RateWindow(this.now);
    this.limits = new Limits(this);
    this.tokens = new TokensRepo(o.db, this.now);
    this.exportLinks = new ExportLinks(this.settings, this.now);
  }

  // ------------------------------------------------------------------ live settings (admin settings override the env defaults)

  private setting<T>(key: string, fallback: T): T { const v = this.settings.get<T>(key); return v === undefined ? fallback : v; }
  registration = (): RegistrationMode => this.setting("registration", this.config.registration);
  usersCanInvite = () => this.setting("users_can_invite", this.config.usersCanInvite);
  guestEditLinks = () => this.setting("guest_edit_links", this.config.allowGuestEditLinks);
  guestExport = () => this.setting("guest_export", this.config.guestExport);
  maxLinksPerProject = () => this.config.maxLinksPerProject;

  adminSettings(): AdminSettings {
    return { ...this.limits.values(), registration: this.registration(), usersCanInvite: this.usersCanInvite(), guestEditLinks: this.guestEditLinks(), guestExport: this.guestExport(), maxLinksPerProject: this.maxLinksPerProject() };
  }

  /** The effective settings plus what the environment (the defaults) says, and which keys an admin changed at runtime ("default" vs "custom" in the UI). */
  adminSettingsInfo(): AdminSettingsInfo {
    const c = this.config, l = c.limits;
    const defaults: AdminSettings = {
      defaultUserStorageMb: l.defaultUserStorageMb, defaultUserMaxProjects: l.defaultUserMaxProjects, maxProjectMb: l.maxProjectMb, maxUploadMb: l.maxUploadMb, maxFilesPerProject: l.maxFilesPerProject,
      maxDocMb: l.maxDocMb, maxCompilesPerUser: l.maxCompilesPerUser, maxLspPerUser: l.maxLspPerUser, maxWsPerIp: l.maxWsPerIp,
      registration: c.registration, usersCanInvite: c.usersCanInvite, guestEditLinks: c.allowGuestEditLinks, guestExport: c.guestExport, maxLinksPerProject: c.maxLinksPerProject,
    };
    const current = this.adminSettings();
    const overridden = (Object.keys(defaults) as (keyof AdminSettings)[]).filter((k) => current[k] !== defaults[k]);
    return { ...current, defaults, overridden };
  }

  /** Subscribe to "someone's access may have changed" (link revoked, member removed, user disabled, session ended): long-lived connections re-check at once. */
  onAccessChanged(fn: () => void): () => void { this.accessListeners.add(fn); return () => this.accessListeners.delete(fn); }
  notifyAccessChanged() { for (const fn of [...this.accessListeners]) { try { fn(); } catch { /* listener failed */ } } }

  // ------------------------------------------------------------------ startup

  /** Housekeeping timers (unref'd); returns a stop function. */
  startMaintenance(): () => void {
    const run = () => { try { this.sessions.prune(); this.audit.prune(); this.limiter.prune(); } catch (e) { log.warn("auth maintenance failed", { error: e }); } };
    run();
    const t = setInterval(run, 3600_000);
    t.unref?.();
    const stopLimits = this.limits.start();
    return () => { clearInterval(t); stopLimits(); };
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
        if (problem) throw new Error(`Invalid ADMIN_PASSWORD: ${problem.message}`);
      }
      const hash = await this.passwords.hash(adminPassword ?? "admin");
      // The hash above is awaited, so another bootstrap (a second start-up on the same database, a second call) may have created the account
      // meanwhile: the check and the creation happen in ONE immediate transaction, so exactly one administrator and one setup state result.
      let created: UserRow | null = null;
      this.db.transaction(() => {
        if (this.users.count() !== 0) return;
        created = this.users.create({ username: adminUsername, passwordHash: hash, role: "admin", mustChangePassword: isDefault }, this.now());
        if (isDefault) this.settings.set("setup_pending", created.id); // setup ends when THIS account's default password is replaced
        this.audit.log({ kind: "bootstrap_admin", actorUserId: created.id, target: created.username, detail: { defaultPassword: isDefault } });
      }).immediate();
      if (created) {
        const admin = created as UserRow;
        if (isDefault) log.warn(`created the administrator account "${adminUsername}" with the default password "admin"; it must be changed at first sign-in (the instance is locked down until then)`, { user: admin.username });
        else log.info(`created the administrator account "${adminUsername}" from ADMIN_USERNAME/ADMIN_PASSWORD`);
      }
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
      registration: accounts ? this.registration() : "closed",
      setupRequired: this.setupRequired(),
      guestEditLinks: accounts && this.guestEditLinks(),
      guestExport: accounts && this.guestExport(),
      usersCanInvite: accounts && this.registration() !== "closed" && this.usersCanInvite(),
      showIps: this.config.showIps,
      version: this.version,
    };
  }

  // ------------------------------------------------------------------ principals

  clientIp = (req: Request, server?: unknown) => clientIp(req, server, this.config);
  secureCookies = (req: Request) => cookieSecure(req, this.config, this.publicUrl);

  private ipForIdentity = (ip: string | undefined) => (this.config.showIps === "everyone" ? ip : undefined);

  private userPrincipal(u: UserRow, ip: string | undefined, sessionKey: string): Principal {
    const identity: ClientIdentity = { name: u.display_name, icon: u.icon, color: u.color, kind: "human", userId: u.id, authorId: `u:${u.id}`, ...(this.ipForIdentity(ip) ? { ip: this.ipForIdentity(ip) } : {}) };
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
      const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
      if (req.headers.has("authorization") && new URL(req.url).pathname === "/mcp") {
        // API tokens authenticate `/mcp` only; everywhere else the header is ignored (a token is not a login)
        p = (bearer && this.tokenPrincipal(bearer, ip)) || { ...this.anonymous(ip), tokenError: "invalid_token" as const };
        this.principals.set(req, p);
        return p;
      }
      const token = readSessionCookie(req.headers.get("cookie"));
      const s = token ? this.sessions.resolve(token) : null;
      const found = s ? this.principalFromSession(s, ip) : null;
      if (s && found) {
        p = found;
        if (s.refreshCookie && token) this.cookies.set(req, { token, expiresAt: s.expiresAt });
      } else p = this.anonymous(ip);
    }
    this.principals.set(req, p);
    return p;
  }

  pendingCookie(req: Request): PendingCookie | undefined { return this.cookies.get(req); }

  /** The principal behind an API token: the OWNER's current rights, capped by the token's scope and project restriction (see `roles.ts`). null = refused. */
  private tokenPrincipal(secret: string, ip: string | undefined): Principal | null {
    if (!secret.startsWith(TOKEN_PREFIX)) return null;
    const row = this.tokens.byToken(secret);
    if (!row || this.tokens.status(row) !== "active") return null;
    const user = this.users.byId(row.user_id);
    if (!user || user.disabled) return null;
    const { first } = this.tokens.touch(row, ip);
    if (first) this.audit.log({ kind: "token_first_use", actorUserId: user.id, ip, target: row.id, detail: { label: row.label, scope: row.scope } });
    const identity = accountAgentIdentity({ id: user.id, displayName: user.display_name }, row.label, this.ipForIdentity(ip));
    const restricted = this.setupRequired() ? "setup_required" : user.must_change_password ? "password_change_required" : undefined;
    // an admin's token acts with that admin's own projects and memberships, never as "admin of everything"
    return { kind: "token", userId: user.id, username: user.username, role: user.role, isAdmin: false, name: identity.name, ip, identity, tokenId: row.id, tokenScope: row.scope, tokenProjectId: row.project_id, ...(restricted ? { restricted } : {}) };
  }

  private guestPrincipal(g: NonNullable<ResolvedSession["guest"]>, ip: string | undefined, sessionKey: string): Principal | null {
    const link = this.shares.byId(g.linkId);
    if (!link) return null;
    // with guest edit links switched off, existing editor guests are capped at commenting
    const role: MemberRole = link.role === "editor" && !this.guestEditLinks() ? "commenter" : link.role;
    const identity: ClientIdentity = { name: g.name, icon: g.icon, color: g.color, kind: "human", guest: true, authorId: `g:${link.id}:${g.name}`, sessionId: shortId(sessionKey), ...(this.ipForIdentity(ip) ? { ip: this.ipForIdentity(ip) } : {}) };
    return {
      kind: "guest", role: null, isAdmin: false, name: g.name, ip, identity, sessionKey, linkId: link.id, linkProjectId: link.project_id, linkRole: role, allowClone: link.allow_clone === 1,
      ...(this.setupRequired() ? { restricted: "setup_required" as const } : {}),
    };
  }

  private principalFromSession(s: ResolvedSession, ip: string | undefined): Principal | null {
    if (s.userId) {
      const user = this.users.byId(s.userId);
      return user && !user.disabled ? this.userPrincipal(user, ip, s.idHash) : null;
    }
    return s.guest ? this.guestPrincipal(s.guest, ip, s.idHash) : null;
  }

  /** Re-check a long-lived connection's principal against the database (session revoked? user disabled? link revoked? role changed?). */
  refresh(p: Principal): Principal {
    if (this.mode === "none") return p;
    if ((p.kind !== "user" && p.kind !== "guest") || !p.sessionKey) return this.setupRequired() ? { ...p, restricted: "setup_required" } : p;
    const s = this.sessions.resolveHash(p.sessionKey, false);
    return (s && this.principalFromSession(s, p.ip)) || this.anonymous(p.ip);
  }

  /** Why a long-lived connection of `p` has to end: for the `session-ended` SSE event and websocket close reasons. */
  endReason(p: Principal): "revoked" | "expired" | "disabled" | "access-lost" {
    if (!p.sessionKey) return "revoked";
    if (p.userId && this.users.byId(p.userId)?.disabled) return "disabled"; // (disabling also deletes the sessions)
    switch (this.sessions.endState(p.sessionKey)) {
      case "missing": case "link-revoked": return "revoked";
      case "expired": case "link-expired": return "expired";
      case "user-disabled": return "disabled";
      default: return "access-lost"; // still signed in, but the project is no longer accessible (member removed, link switched to account-only ...)
    }
  }

  /** Change display name / icon / colour of the signed-in account or of the guest session. Returns the refreshed principal. */
  updateProfile(p: Principal, patch: { displayName?: string; icon?: string; color?: string }): Principal {
    if (p.kind === "user" && p.userId) {
      this.users.setProfile(p.userId, patch);
      this.audit.log({ kind: "profile_update", actorUserId: p.userId, ip: p.ip, detail: { ...patch } });
    } else if (p.kind === "guest" && p.sessionKey) {
      this.sessions.updateGuest(p.sessionKey, { name: patch.displayName ?? p.name, icon: patch.icon ?? p.identity.icon, color: patch.color ?? p.identity.color });
    } else throw new AppError(401, "unauthenticated", "Sign in to continue.");
    const next = this.refresh(p);
    this.notifyAccessChanged(); // open sockets re-stamp their awareness
    return next;
  }

  // ------------------------------------------------------------------ decisions

  roleOf = (p: Principal, projectId: string): RoleInfo | null => this.access.projectRole(p, projectId);

  /** The single decision point (see `authorize.ts`). */
  authorize = (p: Principal, action: Action, resource: Resource = {}, opts: { allowRestricted?: boolean; allowGuest?: boolean } = {}): Decision =>
    authorize({ mode: this.mode, roleOf: this.roleOf }, p, action, resource, opts);

  /** Like `authorize`, throwing the matching HTTP error. Returns the project role on success. */
  require(p: Principal, action: Action, projectId?: string, opts: { allowRestricted?: boolean; allowGuest?: boolean } = {}): Decision & { ok: true } {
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
      const lock = this.limiter.fail(k1, this.config.limits.loginMaxPerUser, USER_LOCK_CAP_MS);
      const lockIp = this.limiter.fail(k2, this.config.limits.loginMaxPerIp, IP_LOCK_CAP_MS);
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
    if (s?.userId) this.audit.log({ kind: "logout", actorUserId: s.userId, ip });
    this.notifyAccessChanged();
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
      const lock = this.limiter.fail(key, this.config.limits.loginMaxPerUser, USER_LOCK_CAP_MS);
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
    return { kind: "user", user: toAuthUser(user), mustChangePassword: user.must_change_password === 1, setupRequired: this.setupRequired() };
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
