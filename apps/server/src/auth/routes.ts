import type { Context, Hono } from "hono";
import { z } from "zod";
import type { ProjectAccess, ProjectMembers } from "@typst-collab/shared";
import type { ProjectStore } from "../context";
import { AppError, NotFoundError, ValidationError } from "../core/errors";
import { json, serverOf } from "../core/http";
import { clearCookies, readSessionCookie, sessionCookie } from "./cookies";
import { canDo } from "./authorize";
import type { AuthService } from "./service";
import { toAuthUser } from "./users";
import { hashToken } from "./tokens";
import { guestMe } from "./sharing";
import { syncAuthors, validColor, validDisplayName, validIcon } from "./profile";
import type { DocManager } from "../core/docs";

const disabledError = () => new AppError(404, "auth_disabled", "Accounts are disabled on this server (AUTH_MODE=none).");

/** Auth API (`/api/auth/*`) plus the per-project access / members / transfer endpoints. */
export function mountAuthRoutes(app: Hono, auth: AuthService, store: ProjectStore & { docs?: DocManager }) {
  const accountsOnly = () => { if (auth.mode !== "accounts") throw disabledError(); };
  const setCookie = (c: Context, token: string, expiresAt: number) =>
    c.header("set-cookie", sessionCookie(token, auth.secureCookies(c.req.raw), Math.max(0, Math.floor((expiresAt - auth.now()) / 1000))), { append: true });
  const clear = (c: Context) => { for (const v of clearCookies(auth.secureCookies(c.req.raw))) c.header("set-cookie", v, { append: true }); };
  const ip = (c: Context) => auth.clientIp(c.req.raw, serverOf(c));

  app.get("/api/auth/config", (c) => c.json(auth.configInfo()));

  app.post("/api/auth/login", async (c) => {
    accountsOnly();
    const body = await json(c, z.object({ username: z.string(), password: z.string() }));
    const old = readSessionCookie(c.req.header("cookie"));
    try {
      const r = await auth.login(body, { ip: ip(c), userAgent: c.req.header("user-agent") });
      if (old) auth.sessions.deleteHash(hashToken(old)); // no session reuse across logins
      setCookie(c, r.token, r.expiresAt);
      return c.json({ kind: "user", user: toAuthUser(r.user), mustChangePassword: r.user.must_change_password === 1, setupRequired: auth.setupRequired() });
    } catch (e) {
      if (e instanceof AppError && e.status === 429) c.header("retry-after", String((e.details as { retryAfterSec: number }).retryAfterSec));
      throw e;
    }
  });

  app.post("/api/auth/logout", (c) => {
    if (auth.mode === "accounts") { auth.logout(c.req.raw, ip(c)); clear(c); }
    return c.json({ ok: true });
  });

  app.get("/api/auth/me", async (c) => {
    accountsOnly();
    const p = c.get("principal");
    return c.json(p.kind === "guest" ? await guestMe(auth, store, p) : auth.me(p));
  });

  app.patch("/api/auth/me", async (c) => {
    accountsOnly();
    const p = c.get("principal");
    const body = await json(c, z.object({ displayName: z.string().optional(), icon: z.string().optional(), color: z.string().optional() }).strict());
    if (body.displayName === undefined && body.icon === undefined && body.color === undefined) throw new ValidationError("Nothing to update (expected displayName, icon and/or color)");
    const displayName = body.displayName === undefined ? undefined : validDisplayName(body.displayName);
    const icon = body.icon === undefined ? undefined : validIcon(body.icon);
    const color = body.color === undefined ? undefined : validColor(body.color);
    const before = p.identity;
    const next = auth.updateProfile(p, { displayName, icon, color });
    if (store.docs) syncAuthors(store.docs, before.authorId, next.identity);
    return c.json(next.kind === "guest" ? await guestMe(auth, store, next) : auth.me(next));
  });

  app.post("/api/auth/change-password", async (c) => {
    accountsOnly();
    const p = c.get("principal");
    if (p.kind !== "user") throw new AppError(401, "unauthenticated", "Sign in to continue.");
    const body = await json(c, z.object({ currentPassword: z.string(), newPassword: z.string() }));
    const user = await auth.changePassword(p, body);
    return c.json({ ok: true, user: toAuthUser(user), setupRequired: auth.setupRequired() });
  });

  app.get("/api/auth/sessions", (c) => {
    accountsOnly();
    const p = c.get("principal");
    return c.json(auth.sessions.list(p.userId!, p.sessionKey));
  });

  app.delete("/api/auth/sessions/:id", (c) => {
    accountsOnly();
    const p = c.get("principal");
    const removed = auth.sessions.deleteByShortId(p.userId!, c.req.param("id"));
    if (!removed) throw new NotFoundError("Session not found");
    auth.audit.log({ kind: "session_revoke", actorUserId: p.userId, ip: ip(c) });
    if (removed === p.sessionKey) clear(c);
    auth.notifyAccessChanged();
    return c.json({ ok: true, current: removed === p.sessionKey });
  });

  app.post("/api/auth/logout-all", (c) => {
    accountsOnly();
    const p = c.get("principal");
    const revoked = auth.sessions.deleteAll(p.userId!);
    auth.audit.log({ kind: "logout_all", actorUserId: p.userId, ip: ip(c), detail: { revoked } });
    clear(c);
    auth.notifyAccessChanged();
    return c.json({ ok: true, revoked });
  });

  // ---- per-project access

  app.get("/api/projects/:id/access", async (c) => {
    const id = c.req.param("id");
    if (!(await store.getProject(id))) throw new NotFoundError("Project not found");
    if (auth.mode === "none") return c.json({ role: "owner", canEdit: true, canComment: true, canManage: true, canClone: true } satisfies ProjectAccess);
    const p = c.get("principal");
    const info = auth.roleOf(p, id);
    if (!info) throw new NotFoundError("Project not found");
    return c.json({
      role: info.role,
      canEdit: canDo(info.role, "project:edit"),
      canComment: canDo(info.role, "project:comment"),
      canManage: canDo(info.role, "project:manage"),
      canClone: info.role === "owner" || (p.kind === "guest" ? !!p.allowClone : !!p.userId && auth.access.memberAllowClone(id, p.userId)),
      ...(info.viaAdmin ? { viaAdmin: true } : {}),
      ...(() => { const q = auth.limits.quotaLevelFor(id, p); return q ? { quotaLevel: q } : {}; })(),
    } satisfies ProjectAccess);
  });

  const target = (body: { userId?: string; username?: string }) => {
    const u = body.userId ? auth.users.byId(body.userId) : body.username ? auth.users.byUsername(body.username.trim()) : null;
    if (!u) throw new AppError(404, "user_not_found", "No such user.");
    if (u.disabled) throw new ValidationError("That account is disabled.");
    return u;
  };

  app.get("/api/projects/:id/members", async (c) => {
    accountsOnly();
    const id = c.req.param("id");
    if (!(await store.getProject(id))) throw new NotFoundError("Project not found");
    return c.json(auth.access.members(id) satisfies ProjectMembers);
  });

  app.put("/api/projects/:id/members", async (c) => {
    accountsOnly();
    const id = c.req.param("id");
    if (!(await store.getProject(id))) throw new NotFoundError("Project not found");
    const body = await json(c, z.object({ userId: z.string().optional(), username: z.string().optional(), role: z.enum(["editor", "commenter", "viewer"]), allowClone: z.boolean().optional() }));
    const u = target(body);
    if (auth.access.ownerOf(id) === u.id) throw new ValidationError("That user already owns the project.");
    const p = c.get("principal");
    auth.access.setMember(id, u.id, body.role, p.userId ?? null, auth.now(), body.allowClone);
    auth.notifyAccessChanged();
    auth.audit.log({ kind: "member_set", actorUserId: p.userId, ip: ip(c), target: id, detail: { user: u.username, role: body.role, allowClone: body.allowClone } });
    return c.json(auth.access.members(id) satisfies ProjectMembers);
  });

  app.delete("/api/projects/:id/members/:userId", async (c) => {
    accountsOnly();
    const id = c.req.param("id");
    if (!(await store.getProject(id))) throw new NotFoundError("Project not found");
    const p = c.get("principal");
    if (!auth.access.removeMember(id, c.req.param("userId"))) throw new NotFoundError("That user is not a member of the project");
    auth.audit.log({ kind: "member_remove", actorUserId: p.userId, ip: ip(c), target: id, detail: { userId: c.req.param("userId") } });
    auth.notifyAccessChanged();
    return c.json(auth.access.members(id) satisfies ProjectMembers);
  });

  app.post("/api/projects/:id/transfer", async (c) => {
    accountsOnly();
    const id = c.req.param("id");
    if (!(await store.getProject(id))) throw new NotFoundError("Project not found");
    const body = await json(c, z.object({ userId: z.string().optional(), username: z.string().optional(), keepAsEditor: z.boolean().optional(), keepAccess: z.union([z.boolean(), z.enum(["editor", "commenter", "viewer"])]).optional() }));
    const u = target(body);
    const previous = auth.access.ownerOf(id) ?? null;
    if (previous === u.id) throw new ValidationError("That user already owns the project.");
    const p = c.get("principal");
    auth.access.setOwner(id, u.id);
    // the previous owner may stay on the project: keepAccess = true | "editor" | "commenter" | "viewer" (keepAsEditor is the old spelling of true)
    const keep = body.keepAccess === undefined || body.keepAccess === true ? (body.keepAccess === true || body.keepAsEditor ? "editor" : null) : body.keepAccess === false ? null : body.keepAccess;
    if (keep && previous) auth.access.setMember(id, previous, keep, p.userId ?? null, auth.now(), true);
    auth.audit.log({ kind: "project_transfer", actorUserId: p.userId, ip: ip(c), target: id, detail: { from: previous, to: u.id, keepAccess: keep } });
    auth.notifyAccessChanged();
    return c.json({ ok: true, ...auth.access.members(id) });
  });
}
