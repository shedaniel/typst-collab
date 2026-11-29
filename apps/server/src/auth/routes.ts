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

const disabledError = () => new AppError(404, "auth_disabled", "Accounts are disabled on this server (AUTH_MODE=none).");

/** Auth API (`/api/auth/*`) plus the per-project access / members / transfer endpoints. */
export function mountAuthRoutes(app: Hono, auth: AuthService, store: ProjectStore) {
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
      return c.json({ user: toAuthUser(r.user), mustChangePassword: r.user.must_change_password === 1, setupRequired: auth.setupRequired() });
    } catch (e) {
      if (e instanceof AppError && e.status === 429) c.header("retry-after", String((e.details as { retryAfterSec: number }).retryAfterSec));
      throw e;
    }
  });

  app.post("/api/auth/logout", (c) => {
    if (auth.mode === "accounts") { auth.logout(c.req.raw, ip(c)); clear(c); }
    return c.json({ ok: true });
  });

  app.get("/api/auth/me", (c) => { accountsOnly(); return c.json(auth.me(c.get("principal"))); });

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
    return c.json({ ok: true, current: removed === p.sessionKey });
  });

  app.post("/api/auth/logout-all", (c) => {
    accountsOnly();
    const p = c.get("principal");
    const revoked = auth.sessions.deleteAll(p.userId!);
    auth.audit.log({ kind: "logout_all", actorUserId: p.userId, ip: ip(c), detail: { revoked } });
    clear(c);
    return c.json({ ok: true, revoked });
  });

  // ---- per-project access

  app.get("/api/projects/:id/access", async (c) => {
    const id = c.req.param("id");
    if (!(await store.getProject(id))) throw new NotFoundError("Project not found");
    if (auth.mode === "none") return c.json({ role: "owner", canEdit: true, canComment: true, canManage: true } satisfies ProjectAccess);
    const info = auth.roleOf(c.get("principal"), id);
    if (!info) throw new NotFoundError("Project not found");
    return c.json({
      role: info.role,
      canEdit: canDo(info.role, "project:edit"),
      canComment: canDo(info.role, "project:comment"),
      canManage: canDo(info.role, "project:manage"),
      ...(info.viaAdmin ? { viaAdmin: true } : {}),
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
    const body = await json(c, z.object({ userId: z.string().optional(), username: z.string().optional(), role: z.enum(["editor", "commenter", "viewer"]) }));
    const u = target(body);
    if (auth.access.ownerOf(id) === u.id) throw new ValidationError("That user already owns the project.");
    const p = c.get("principal");
    auth.access.setMember(id, u.id, body.role, p.userId ?? null, auth.now());
    auth.audit.log({ kind: "member_set", actorUserId: p.userId, ip: ip(c), target: id, detail: { user: u.username, role: body.role } });
    return c.json(auth.access.members(id) satisfies ProjectMembers);
  });

  app.delete("/api/projects/:id/members/:userId", async (c) => {
    accountsOnly();
    const id = c.req.param("id");
    if (!(await store.getProject(id))) throw new NotFoundError("Project not found");
    const p = c.get("principal");
    if (!auth.access.removeMember(id, c.req.param("userId"))) throw new NotFoundError("That user is not a member of the project");
    auth.audit.log({ kind: "member_remove", actorUserId: p.userId, ip: ip(c), target: id, detail: { userId: c.req.param("userId") } });
    return c.json(auth.access.members(id) satisfies ProjectMembers);
  });

  app.post("/api/projects/:id/transfer", async (c) => {
    accountsOnly();
    const id = c.req.param("id");
    if (!(await store.getProject(id))) throw new NotFoundError("Project not found");
    const body = await json(c, z.object({ userId: z.string().optional(), username: z.string().optional(), keepAsEditor: z.boolean().optional() }));
    const u = target(body);
    const previous = auth.access.ownerOf(id) ?? null;
    if (previous === u.id) throw new ValidationError("That user already owns the project.");
    const p = c.get("principal");
    auth.access.setOwner(id, u.id);
    if (body.keepAsEditor && previous) auth.access.setMember(id, previous, "editor", p.userId ?? null, auth.now());
    auth.audit.log({ kind: "project_transfer", actorUserId: p.userId, ip: ip(c), target: id, detail: { from: previous, to: u.id, keepAsEditor: !!body.keepAsEditor } });
    return c.json({ ok: true, ...auth.access.members(id) });
  });
}
