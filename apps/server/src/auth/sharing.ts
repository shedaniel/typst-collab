import { PROJECT_ROLE_RANK, roleAtLeast } from "@typst-collab/shared";
import type { Context, Hono } from "hono";
import { z } from "zod";
import { AVATAR_ICONS, IDENTITY_COLORS, randomIdentity, type AuthMe, type GuestMe, type InviteInfo, type InviteLookup, type LinkRole, type MemberRole, type ShareLinkInfo, type ShareResolveInfo } from "@typst-collab/shared";
import type { ProjectStore } from "../context";
import { AppError, NotFoundError, ValidationError } from "../core/errors";
import { json, serverOf } from "../core/http";
import { createUser } from "./admin";
import { readSessionCookie, sessionCookie } from "./cookies";
import { checkPassword } from "./passwords";
import { requestOrigin } from "./request";
import type { AuthService } from "./service";
import { linkStatus, PRESET_MS, type ShareRow } from "./shares";
import { validDisplayName } from "./profile";
import { shortId } from "./sessions";
import { hashToken } from "./tokens";
import { toAuthUser, toUserRef } from "./users";
import type { InviteRow } from "./invites";
import type { Principal } from "./types";

const HOUR = 3600_000;
const TEN_YEARS = 10 * 365 * 86_400_000;
const RANK = PROJECT_ROLE_RANK as Record<string, number>;

const expirySchema = { expires: z.enum(["1h", "1d", "7d", "30d", "never"]).optional(), expiresAt: z.number().int().nullable().optional() };

/** `expires` preset / absolute `expiresAt` (null = never) -> epoch ms or null; `undefined` when neither was given. */
function resolveExpiry(auth: AuthService, b: { expires?: string; expiresAt?: number | null }, max = TEN_YEARS): number | null | undefined {
  const now = auth.now();
  if (b.expiresAt !== undefined && b.expiresAt !== null) {
    if (b.expiresAt <= now) throw new ValidationError("expiresAt must be in the future");
    if (b.expiresAt > now + max) throw new ValidationError("expiresAt is too far in the future");
    return b.expiresAt;
  }
  if (b.expiresAt === null || b.expires === "never") return null;
  if (b.expires) return now + PRESET_MS[b.expires as keyof typeof PRESET_MS];
  return undefined;
}

/** Share links, guest sessions, invites, registration, clone-support lookups (docs/AUTH.md section 8). */
export function mountSharingRoutes(app: Hono, auth: AuthService, store: ProjectStore) {
  const accountsOnly = () => { if (auth.mode !== "accounts") throw new AppError(404, "auth_disabled", "Accounts are disabled on this server (AUTH_MODE=none)."); };
  const ip = (c: Context) => auth.clientIp(c.req.raw, serverOf(c));
  const principalOf = (c: Context): Principal => c.get("principal");
  /** The caller's role on the project, for the audit trail ("a manager created this link"). */
  const actorRole = (c: Context, projectId: string) => auth.roleOf(principalOf(c), projectId)?.role ?? null;
  const baseUrl = (c: Context) => auth.publicUrl ?? requestOrigin(c.req.raw, auth.config.trustProxy);
  const limit = (c: Context, bucket: string, max: number, windowMs: number, key = ip(c) ?? "unknown") => {
    if (max <= 0) return; // 0 = unlimited (RATE_LIMIT_*)
    const r = auth.rates.hit(`${bucket}:${key}`, max, windowMs);
    if (!r.ok) {
      c.header("retry-after", String(r.retryAfterSec));
      throw new AppError(429, "rate_limited", `Too many requests. Try again in ${r.retryAfterSec} seconds.`, { retryAfterSec: r.retryAfterSec });
    }
  };
  const notRestricted = (p: Principal) => {
    if (p.restricted) throw new AppError(403, p.restricted, p.restricted === "setup_required" ? "This instance is not set up yet: sign in as the administrator and choose a new password." : "You must choose a new password before continuing.");
  };
  const setCookie = (c: Context, token: string, expiresAt: number) =>
    c.header("set-cookie", sessionCookie(token, auth.secureCookies(c.req.raw), Math.max(0, Math.floor((expiresAt - auth.now()) / 1000))), { append: true });
  const nameOf = (id: string | null) => { const u = id ? auth.users.byId(id) : null; return u ? { id: u.id, displayName: u.display_name } : null; };

  // ------------------------------------------------------------------ share links (owner / admin)

  const view = (r: ShareRow): ShareLinkInfo => ({
    id: r.id, label: r.label, role: r.role, requireAccount: r.require_account === 1, allowClone: r.allow_clone === 1, createdAt: r.created_at, expiresAt: r.expires_at,
    maxUses: r.max_uses, useCount: r.use_count, lastUsedAt: r.last_used_at, revokedAt: r.revoked_at, status: linkStatus(r, auth.now()), createdBy: nameOf(r.created_by), activeGuests: linkStatus(r, auth.now()) === "active" ? auth.shares.guestCount(r.id) : 0,
  });
  const mine = async (c: Context): Promise<ShareRow> => {
    accountsOnly();
    const projectId = c.req.param("id")!;
    if (!(await store.getProject(projectId))) throw new NotFoundError("Project not found");
    const link = auth.shares.byId(c.req.param("linkId") ?? "");
    if (!link || link.project_id !== projectId) throw new NotFoundError("Share link not found"); // also: a link of another project
    return link;
  };
  const checkRole = (role: LinkRole, requireAccount: boolean) => {
    if (role === "editor" && !requireAccount && !auth.guestEditLinks()) throw new AppError(403, "guest_edit_disabled", "Edit links for guests are disabled on this server. Require an account or choose another role.");
  };

  app.get("/api/projects/:id/shares", async (c) => {
    accountsOnly();
    const id = c.req.param("id");
    if (!(await store.getProject(id))) throw new NotFoundError("Project not found");
    return c.json(auth.shares.list(id).map(view));
  });

  app.post("/api/projects/:id/shares", async (c) => {
    accountsOnly();
    const projectId = c.req.param("id");
    if (!(await store.getProject(projectId))) throw new NotFoundError("Project not found");
    const b = await json(c, z.object({
      role: z.enum(["viewer", "commenter", "editor"]), label: z.string().max(80).nullable().optional(), requireAccount: z.boolean().optional(), allowClone: z.boolean().optional(),
      maxUses: z.number().int().min(1).max(100_000).nullable().optional(), ...expirySchema,
    }));
    checkRole(b.role, !!b.requireAccount);
    if (auth.shares.activeCount(projectId) >= auth.maxLinksPerProject()) throw new AppError(409, "too_many_links", `A project can have at most ${auth.maxLinksPerProject()} active share links. Revoke one first.`);
    const expiresAt = resolveExpiry(auth, b) ?? (b.expires === undefined && b.expiresAt === undefined ? auth.now() + PRESET_MS["7d"] : null);
    const { row, token } = auth.shares.create({ projectId, role: b.role, label: b.label?.trim() || null, requireAccount: !!b.requireAccount, allowClone: !!b.allowClone, expiresAt, maxUses: b.maxUses ?? null, createdBy: principalOf(c).userId ?? null });
    auth.audit.log({ kind: "share_create", actorUserId: principalOf(c).userId, ip: ip(c), target: projectId, detail: { linkId: row.id, role: row.role, requireAccount: !!b.requireAccount, allowClone: !!b.allowClone, expiresAt, actorRole: actorRole(c, projectId) } });
    return c.json({ link: view(row), token, url: `${baseUrl(c)}/s/${token}` }, 201);
  });

  app.patch("/api/projects/:id/shares/:linkId", async (c) => {
    const link = await mine(c);
    const b = await json(c, z.object({
      label: z.string().max(80).nullable().optional(), role: z.enum(["viewer", "commenter", "editor"]).optional(), requireAccount: z.boolean().optional(), allowClone: z.boolean().optional(),
      maxUses: z.number().int().min(1).max(100_000).nullable().optional(), revoked: z.literal(true).optional(), ...expirySchema,
    }).strict());
    if (link.revoked_at) throw new AppError(409, "link_revoked", "This link is revoked; create a new one.");
    const role = b.role ?? link.role;
    const requireAccount = b.requireAccount ?? link.require_account === 1;
    if (b.role !== undefined || b.requireAccount !== undefined) checkRole(role, requireAccount);
    const expiresAt = resolveExpiry(auth, b);
    auth.shares.update(link.id, { label: b.label === undefined ? undefined : b.label?.trim() || null, role: b.role, requireAccount: b.requireAccount, allowClone: b.allowClone, maxUses: b.maxUses, expiresAt, revoked: b.revoked });
    let ended = 0;
    if (b.revoked || (b.requireAccount && link.require_account === 0)) ended = auth.shares.endGuests(link.id); // revoked (or now account-only): guests are signed out at once
    auth.audit.log({ kind: b.revoked ? "share_revoke" : "share_update", actorUserId: principalOf(c).userId, ip: ip(c), target: link.project_id, detail: { linkId: link.id, ...b, endedGuests: ended, actorRole: actorRole(c, link.project_id) } });
    auth.notifyAccessChanged();
    return c.json(view(auth.shares.byId(link.id)!));
  });

  app.delete("/api/projects/:id/shares/:linkId", async (c) => {
    const link = await mine(c);
    const ended = auth.shares.guestCount(link.id);
    auth.shares.delete(link.id);
    auth.audit.log({ kind: "share_delete", actorUserId: principalOf(c).userId, ip: ip(c), target: link.project_id, detail: { linkId: link.id, endedGuests: ended, actorRole: actorRole(c, link.project_id) } });
    auth.notifyAccessChanged();
    return c.json({ ok: true, endedGuests: ended });
  });

  // ------------------------------------------------------------------ resolving a link, guest sessions

  /** The usable link for a token, or 404 / 410. */
  const usable = (token: unknown): ShareRow => {
    if (typeof token !== "string" || token.length < 20 || token.length > 100) throw new AppError(404, "link_not_found", "This link does not exist.");
    const link = auth.shares.byToken(token);
    if (!link) throw new AppError(404, "link_not_found", "This link does not exist.");
    const status = linkStatus(link, auth.now());
    if (status !== "active") throw new AppError(410, "link_gone", status === "revoked" ? "This link was revoked." : status === "expired" ? "This link has expired." : "This link has reached its maximum number of uses.", { reason: status });
    return link;
  };

  const hasAtLeast = (p: Principal, projectId: string, role: MemberRole) => {
    const r = auth.roleOf(p, projectId)?.role;
    return !!r && RANK[r]! >= RANK[role]!;
  };

  app.post("/api/shares/resolve", async (c) => {
    accountsOnly();
    limit(c, "share", auth.config.limits.rateLimitShareResolvePerMin, 60_000);
    const p = principalOf(c);
    notRestricted(p);
    const { token } = await json(c, z.object({ token: z.string() }));
    const link = usable(token);
    const project = await store.getProject(link.project_id);
    if (!project) throw new AppError(404, "link_not_found", "This link does not exist.");
    return c.json({
      project: { id: project.id, name: project.name, mainFile: project.mainFile, fileCount: project.fileCount, updatedAt: project.updatedAt },
      role: link.role, requireAccount: link.require_account === 1, allowClone: link.allow_clone === 1, label: link.label,
      signedIn: p.kind === "user", alreadyHasAccess: p.kind === "user" && hasAtLeast(p, link.project_id, link.role),
    } satisfies ShareResolveInfo);
  });

  app.post("/api/shares/:token/join", async (c) => {
    accountsOnly();
    limit(c, "share", auth.config.limits.rateLimitShareResolvePerMin, 60_000);
    const p = principalOf(c);
    notRestricted(p);
    const body = await json(c, z.object({ displayName: z.string().optional() }));
    const link = usable(c.req.param("token"));
    const project = await store.getProject(link.project_id);
    if (!project) throw new AppError(404, "link_not_found", "This link does not exist.");

    const exhausted = () => new AppError(410, "link_gone", "This link has reached its maximum number of uses.", { reason: "exhausted" });
    if (p.kind === "user") {
      // an account: record the grant as a membership (never downgrades an existing role)
      let role = auth.roleOf(p, link.project_id)?.role;
      if (!role || RANK[role]! < RANK[link.role]!) {
        if (!auth.shares.markUsed(link.id)) throw exhausted(); // atomic against max_uses
        auth.access.setMember(link.project_id, p.userId!, link.role, null, auth.now(), link.allow_clone === 1 ? true : undefined);
        role = link.role;
        auth.audit.log({ kind: "share_join", actorUserId: p.userId, ip: ip(c), target: link.project_id, detail: { linkId: link.id, as: "user", role } });
        auth.notifyAccessChanged();
      } else if (link.allow_clone === 1 && role !== "owner") auth.access.setMember(link.project_id, p.userId!, role as MemberRole, null, auth.now(), true);
      return c.json({ ok: true, kind: "user", projectId: link.project_id, role });
    }

    if (link.require_account === 1) throw new AppError(403, "account_required", "This link needs an account. Sign in or register, then open the link again.");
    if (link.role === "editor" && !auth.guestEditLinks()) throw new AppError(403, "guest_edit_disabled", "Edit links for guests are disabled on this server.");
    const me = (g: Principal) => ({ ok: true, kind: "guest", projectId: link.project_id, role: g.linkRole, linkId: link.id, name: g.name, icon: g.identity.icon, color: g.identity.color, authorId: g.identity.authorId, sessionId: g.identity.sessionId });
    if (p.kind === "guest" && p.linkId === link.id) return c.json(me(p)); // same link, same session: nothing to do
    if (p.kind === "guest" && p.sessionKey) auth.sessions.deleteHash(p.sessionKey); // switching links replaces the guest session

    const given = body.displayName === undefined || body.displayName.trim() === "" ? undefined : validDisplayName(body.displayName);
    const random = randomIdentity();
    const guest = {
      name: given || random.name,
      icon: AVATAR_ICONS[Math.floor(Math.random() * AVATAR_ICONS.length)]!,
      color: IDENTITY_COLORS[Math.floor(Math.random() * IDENTITY_COLORS.length)]!,
    };
    if (!auth.shares.markUsed(link.id)) throw exhausted(); // atomic against max_uses
    const s = auth.sessions.createGuest(link.id, guest, { ip: ip(c), userAgent: c.req.header("user-agent") });
    auth.audit.log({ kind: "share_join", ip: ip(c), target: link.project_id, detail: { linkId: link.id, as: "guest", role: link.role } });
    setCookie(c, s.token, s.expiresAt);
    return c.json({ ok: true, kind: "guest", projectId: link.project_id, role: link.role, linkId: link.id, ...guest, authorId: `g:${link.id}:${guest.name}`, sessionId: shortId(s.idHash) });
  });

  // ------------------------------------------------------------------ users lookup

  app.get("/api/users/lookup", (c) => {
    accountsOnly();
    const p = principalOf(c);
    limit(c, "lookup", auth.config.limits.rateLimitLookupPerMin, 60_000, p.userId ?? "x");
    const q = (c.req.query("q") ?? "").trim().slice(0, 64);
    if (!q) return c.json([]);
    return c.json(auth.users.search(q, p.userId ?? null, 10).map(toUserRef));
  });

  // ------------------------------------------------------------------ invites

  const mayInvite = (p: Principal) => {
    if (auth.registration() === "closed") throw new AppError(409, "registration_closed", "Registration is closed: set it to \"invite\" in the admin settings first.");
    if (!p.isAdmin && !auth.usersCanInvite()) throw new AppError(403, "forbidden", "Only administrators can create invites on this server.");
  };

  const inviteView = async (r: InviteRow): Promise<InviteInfo> => {
    const project = r.project_id ? await store.getProject(r.project_id) : null;
    const used = r.used_by ? auth.users.byId(r.used_by) : null;
    return {
      id: r.id, kind: r.kind, note: r.note, createdAt: r.created_at ?? 0, expiresAt: r.expires_at, createdBy: nameOf(r.created_by), usedBy: used ? { id: used.id, username: used.username } : null, usedAt: r.used_at,
      project: project ? { id: project.id, name: project.name } : null, projectRole: r.project_role, status: auth.invites.status(r),
    };
  };

  app.post("/api/admin/invites", async (c) => {
    accountsOnly();
    const p = principalOf(c);
    mayInvite(p);
    const b = await json(c, z.object({
      kind: z.enum(["user", "admin"]).optional(), projectId: z.string().optional(), projectRole: z.enum(["viewer", "commenter", "editor", "manager"]).optional(), note: z.string().max(200).optional(),
      expires: z.enum(["1h", "1d", "7d", "30d"]).optional(), expiresAt: z.number().int().optional(),
    }));
    if (b.kind === "admin" && !p.isAdmin) throw new AppError(403, "forbidden", "Only administrators can create admin invites.");
    if (b.projectId) {
      if (!(await store.getProject(b.projectId))) throw new NotFoundError("Project not found");
      if (!p.isAdmin) auth.require(p, "project:manage", b.projectId); // owners and managers (a manager may hand out `manager` invites too, never above their own level)
    } else if (b.projectRole) throw new ValidationError("projectRole needs a projectId");
    const expiresAt = resolveExpiry(auth, b, 90 * 86_400_000) ?? auth.now() + PRESET_MS["7d"];
    if (expiresAt === null) throw new ValidationError("Invites must expire");
    const { row, token } = auth.invites.create({ kind: b.kind ?? "user", createdBy: p.userId ?? null, expiresAt, note: b.note?.trim() || null, projectId: b.projectId ?? null, projectRole: b.projectId ? (b.projectRole ?? "viewer") : null });
    auth.audit.log({ kind: "invite_create", actorUserId: p.userId, ip: ip(c), target: b.projectId ?? null, detail: { inviteId: row.id, kind: row.kind, expiresAt, projectRole: row.project_role, ...(b.projectId ? { actorRole: actorRole(c, b.projectId) } : {}) } });
    return c.json({ invite: await inviteView(row), token, url: `${baseUrl(c)}/invite/${token}` }, 201);
  });

  app.get("/api/admin/invites", async (c) => {
    accountsOnly();
    const p = principalOf(c);
    mayInvite(p);
    return c.json(await Promise.all(auth.invites.list(p.isAdmin ? undefined : p.userId).map(inviteView)));
  });

  app.delete("/api/admin/invites/:id", (c) => {
    accountsOnly();
    const p = principalOf(c);
    mayInvite(p);
    const inv = auth.invites.byId(c.req.param("id") ?? "");
    if (!inv || (!p.isAdmin && inv.created_by !== p.userId)) throw new NotFoundError("Invite not found");
    auth.invites.delete(inv.id);
    auth.audit.log({ kind: "invite_delete", actorUserId: p.userId, ip: ip(c), detail: { inviteId: inv.id, status: auth.invites.status(inv) } });
    return c.json({ ok: true });
  });

  /** An invite is only as good as the rights of the account that issued it, at redeem time too. */
  const creatorStillAllowed = async (inv: InviteRow): Promise<boolean> => {
    if (!inv.created_by) return true;
    const u = auth.users.byId(inv.created_by);
    if (!u || u.disabled) return false;
    if (inv.kind === "admin" && u.role !== "admin") return false;
    if (u.role !== "admin" && !auth.usersCanInvite()) return false;
    if (inv.project_id && u.role !== "admin") {
      const p = { kind: "user", userId: u.id, role: u.role, isAdmin: false, name: u.display_name, identity: { name: u.display_name, icon: u.icon, color: u.color } } as Principal;
      if (!roleAtLeast(auth.roleOf(p, inv.project_id)?.role, "manager")) return false; // the issuer must still be able to manage the project
    }
    return true;
  };

  app.get("/api/invites/:token", async (c) => {
    accountsOnly();
    limit(c, "invite-info", auth.config.limits.rateLimitInviteInfoPerMin, 60_000);
    notRestricted(principalOf(c));
    const inv = auth.invites.byToken(c.req.param("token") ?? "");
    const bad = (reason: "unknown" | "expired" | "used" | "closed" | "unavailable"): InviteLookup => ({ valid: false, reason });
    if (!inv) return c.json(bad("unknown"));
    const status = auth.invites.status(inv);
    if (status !== "active") return c.json(bad(status));
    if (auth.registration() === "closed") return c.json(bad("closed"));
    if (!(await creatorStillAllowed(inv))) return c.json(bad("unavailable"));
    const project = inv.project_id ? await store.getProject(inv.project_id) : null;
    return c.json({
      valid: true, kind: inv.kind, inviterName: nameOf(inv.created_by)?.displayName ?? null, project: project ? { id: project.id, name: project.name } : null,
      projectRole: project ? inv.project_role : null, note: inv.note, expiresAt: inv.expires_at,
    } satisfies InviteLookup);
  });

  // ------------------------------------------------------------------ registration

  const registerBody = z.object({ username: z.string(), displayName: z.string().optional(), password: z.string() });
  const finishLogin = (c: Context, userId: string) => {
    const old = readSessionCookie(c.req.header("cookie"));
    if (old) auth.sessions.deleteHash(hashToken(old));
    const s = auth.sessions.create(userId, { ip: ip(c), userAgent: c.req.header("user-agent") });
    auth.users.touchLogin(userId, auth.now());
    setCookie(c, s.token, s.expiresAt);
    return auth.users.byId(userId)!;
  };
  const strong = (username: string, password: string) => {
    const problem = checkPassword(password, { username });
    if (problem) throw new AppError(400, "weak_password", problem.message, { reason: problem.code });
  };

  app.post("/api/invites/:token/register", async (c) => {
    accountsOnly();
    limit(c, "register", auth.config.limits.rateLimitRegisterPerHour, HOUR);
    notRestricted(principalOf(c));
    const b = await json(c, registerBody);
    if (auth.registration() === "closed") throw new AppError(403, "registration_closed", "Registration is closed on this server.");
    const inv = auth.invites.byToken(c.req.param("token") ?? "");
    if (!inv) throw new AppError(404, "invite_invalid", "This invite does not exist.", { reason: "unknown" });
    const status = auth.invites.status(inv);
    if (status !== "active") throw new AppError(410, "invite_invalid", status === "used" ? "This invite was already used." : "This invite has expired.", { reason: status });
    if (!(await creatorStillAllowed(inv))) throw new AppError(410, "invite_invalid", "This invite is no longer valid.", { reason: "unavailable" });
    strong(b.username.trim().toLowerCase(), b.password);
    if (!auth.invites.consume(inv.id, null)) throw new AppError(410, "invite_invalid", "This invite was already used.", { reason: "used" }); // lost a race
    let created;
    try {
      created = await createUser(auth, { username: b.username, displayName: b.displayName?.trim() ? b.displayName : undefined, role: inv.kind === "admin" ? "admin" : "user", password: b.password }, { userId: inv.created_by, ip: ip(c) }, { strict: true, via: "invite" });
    } catch (e) {
      auth.invites.release(inv.id); // the invite stays usable (e.g. username taken)
      throw e;
    }
    auth.invites.setUsedBy(inv.id, created.user.id);
    let joined: { id: string; name: string; role: MemberRole } | null = null;
    if (inv.project_id) {
      const project = await store.getProject(inv.project_id);
      if (project) {
        auth.access.setMember(project.id, created.user.id, inv.project_role ?? "viewer", inv.created_by, auth.now());
        joined = { id: project.id, name: project.name, role: inv.project_role ?? "viewer" };
      }
    }
    auth.audit.log({ kind: "invite_used", actorUserId: created.user.id, ip: ip(c), detail: { inviteId: inv.id, project: inv.project_id } });
    const user = finishLogin(c, created.user.id);
    return c.json({ kind: "user", user: toAuthUser(user), mustChangePassword: false, setupRequired: false, joinedProject: joined } satisfies AuthMe & { joinedProject: unknown }, 201);
  });

  app.post("/api/auth/register", async (c) => {
    accountsOnly();
    limit(c, "register", auth.config.limits.rateLimitRegisterPerHour, HOUR);
    notRestricted(principalOf(c));
    const b = await json(c, registerBody);
    if (auth.registration() !== "open") throw new AppError(403, "registration_closed", "Open registration is not enabled on this server.");
    strong(b.username.trim().toLowerCase(), b.password);
    const created = await createUser(auth, { username: b.username, displayName: b.displayName?.trim() ? b.displayName : undefined, role: "user", password: b.password }, { ip: ip(c) }, { strict: true, via: "open" });
    const user = finishLogin(c, created.user.id);
    return c.json({ kind: "user", user: toAuthUser(user), mustChangePassword: false, setupRequired: false } satisfies AuthMe, 201);
  });
}

/** `GET /api/auth/me` for a share-link guest. */
export async function guestMe(auth: AuthService, store: ProjectStore, p: Principal): Promise<GuestMe> {
  const project = await store.getProject(p.linkProjectId!);
  if (!project) throw new NotFoundError("Project not found");
  return {
    kind: "guest", project: { id: project.id, name: project.name }, role: p.linkRole!, linkId: p.linkId!, name: p.name, icon: p.identity.icon, color: p.identity.color,
    authorId: p.identity.authorId!, sessionId: p.identity.sessionId!, allowClone: !!p.allowClone, setupRequired: auth.setupRequired(),
  };
}
