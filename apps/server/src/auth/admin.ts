import type { Context, Hono } from "hono";
import { z } from "zod";
import { AppError, NotFoundError, ValidationError } from "../core/errors";
import { json, serverOf } from "../core/http";
import { USERNAME_RE } from "./config";
import { checkPassword } from "./passwords";
import { validDisplayName } from "./profile";
import type { AuthService } from "./service";
import { temporaryPassword } from "./tokens";
import { toAdminUser, type UserRow } from "./users";

export interface CreateUserInput {
  username: string;
  displayName?: string;
  role?: "admin" | "user";
  /** Omitted: a one-time temporary password is generated, returned once, and the user must change it at first sign-in. */
  password?: string;
}

/** Create an account (admin API and CLI). Returns the generated temporary password when none was given. */
const LIMIT_KEYS = ["defaultUserStorageMb", "defaultUserMaxProjects", "maxProjectMb", "maxUploadMb", "maxFilesPerProject", "maxDocMb", "maxCompilesPerUser", "maxLspPerUser", "maxWsPerIp"] as const;

export const REGISTERED_USERNAME_RE = /^[a-z0-9._-]{3,32}$/;

export async function createUser(
  auth: AuthService,
  input: CreateUserInput,
  actor?: { userId?: string | null; ip?: string },
  opts: { /** self-service registration: 3-32 of [a-z0-9._-], stored lower-case; `mustChangePassword` stays false for the chosen password */ strict?: boolean; via?: string } = {},
): Promise<{ user: UserRow; temporaryPassword?: string }> {
  let username = input.username.trim();
  if (opts.strict) {
    username = username.toLowerCase();
    if (!REGISTERED_USERNAME_RE.test(username)) throw new ValidationError("Username must be 3-32 characters: lower-case letters, digits, '.', '_' or '-'.");
  } else if (!USERNAME_RE.test(username)) throw new ValidationError("Username must be 2-32 characters: letters, digits, '.', '_' or '-' (starting with a letter or digit).");
  if (auth.users.byUsername(username)) throw new AppError(409, "username_taken", "That username is already taken.");
  const displayName = input.displayName === undefined ? username : validDisplayName(input.displayName);
  let password = input.password;
  let temp: string | undefined;
  if (password === undefined) password = temp = temporaryPassword();
  else {
    const problem = checkPassword(password, { username });
    if (problem) throw new AppError(400, "weak_password", problem.message, { reason: problem.code });
  }
  const user = auth.users.create({ username, displayName, passwordHash: await auth.passwords.hash(password), role: input.role ?? "user", mustChangePassword: temp !== undefined }, auth.now());
  auth.audit.log({ kind: "user_create", actorUserId: actor?.userId ?? null, ip: actor?.ip, target: user.username, detail: { id: user.id, role: user.role, temporaryPassword: temp !== undefined, ...(opts.via ? { via: opts.via } : {}) } });
  return { user, temporaryPassword: temp };
}

/** Admin-only user management: `/api/admin/users`. */
export function mountAdminRoutes(app: Hono, auth: AuthService) {
  const accountsOnly = () => { if (auth.mode !== "accounts") throw new AppError(404, "auth_disabled", "Accounts are disabled on this server (AUTH_MODE=none)."); };
  const ip = (c: Context) => auth.clientIp(c.req.raw, serverOf(c));
  const actorId = (c: Context) => c.get("principal").userId ?? null;
  const view = (u: UserRow) => {
    const lim = auth.limits.forUser(u.id);
    return toAdminUser(u, auth.users.projectCount(u.id), { usedBytes: auth.limits.usage?.ownerUsage(u.id).usedBytes ?? 0, storageBytes: lim.storageBytes, maxProjects: lim.maxProjects });
  };
  const target = (c: Context) => auth.users.byId(c.req.param("id") ?? "") ?? (() => { throw new NotFoundError("User not found"); })();
  const lastAdminGuard = (u: UserRow) => {
    if (u.role === "admin" && !u.disabled && auth.users.enabledAdmins() <= 1) throw new AppError(409, "last_admin", "That would leave the instance without an enabled administrator.");
  };

  // ---- sessions of an account (support: "sign this person out")
  const sessionIp = <T extends { ip: string | null }>(list: T[]) => (auth.config.showIps === "none" ? list.map((x) => ({ ...x, ip: null })) : list);
  app.get("/api/admin/users/:id/sessions", (c) => { accountsOnly(); return c.json(sessionIp(auth.sessions.list(target(c).id))); });
  app.delete("/api/admin/users/:id/sessions/:sid", (c) => {
    accountsOnly();
    const u = target(c);
    if (!auth.sessions.deleteByShortId(u.id, c.req.param("sid") ?? "")) throw new NotFoundError("Session not found");
    auth.audit.log({ kind: "session_revoke_admin", actorUserId: actorId(c), ip: ip(c), target: u.username, detail: { userId: u.id } });
    auth.notifyAccessChanged();
    return c.json({ ok: true });
  });
  app.delete("/api/admin/users/:id/sessions", (c) => {
    accountsOnly();
    const u = target(c);
    const revoked = auth.sessions.deleteAll(u.id);
    auth.audit.log({ kind: "session_revoke_admin", actorUserId: actorId(c), ip: ip(c), target: u.username, detail: { userId: u.id, revoked } });
    auth.notifyAccessChanged();
    return c.json({ ok: true, revoked });
  });

  app.get("/api/admin/settings", (c) => { accountsOnly(); return c.json(auth.adminSettingsInfo()); });

  app.patch("/api/admin/settings", async (c) => {
    accountsOnly();
    const body = await json(c, z.object({
      registration: z.enum(["closed", "invite", "open"]).optional(), usersCanInvite: z.boolean().optional(),
      guestEditLinks: z.boolean().optional(), guestExport: z.boolean().optional(),
      // limits (MiB / counts, 0 = unlimited)
      ...Object.fromEntries(LIMIT_KEYS.map((k) => [k, z.number().int().min(0).max(100_000_000).optional()])),
    }).strict());
    const keys = { registration: "registration", usersCanInvite: "users_can_invite", guestEditLinks: "guest_edit_links", guestExport: "guest_export" } as const;
    const changes: Record<string, unknown> = {};
    const limitPatch: Record<string, number> = {};
    for (const [k, v] of Object.entries(body)) {
      if (v === undefined) continue;
      if ((LIMIT_KEYS as readonly string[]).includes(k)) { limitPatch[k] = v as unknown as number; changes[k] = { from: (auth.limits.values() as unknown as Record<string, number>)[k], to: v }; }
      else { auth.settings.set(keys[k as keyof typeof keys], v); changes[k] = v; }
    }
    if (Object.keys(limitPatch).length) auth.limits.setOverrides(limitPatch);
    if (Object.keys(changes).length) { auth.audit.log({ kind: "settings_update", actorUserId: actorId(c), ip: ip(c), detail: changes }); auth.notifyAccessChanged(); }
    return c.json(auth.adminSettingsInfo());
  });

  app.get("/api/admin/users", (c) => { accountsOnly(); return c.json(auth.users.list().map(view)); });

  app.post("/api/admin/users", async (c) => {
    accountsOnly();
    const body = await json(c, z.object({ username: z.string(), displayName: z.string().optional(), role: z.enum(["user", "admin"]).optional(), password: z.string().optional() }));
    const { user, temporaryPassword: temp } = await createUser(auth, body, { userId: actorId(c), ip: ip(c) });
    return c.json({ user: view(user), ...(temp ? { temporaryPassword: temp } : {}) }, 201);
  });

  app.patch("/api/admin/users/:id", async (c) => {
    accountsOnly();
    const u = target(c);
    const body = await json(c, z.object({
      disabled: z.boolean().optional(), role: z.enum(["user", "admin"]).optional(), displayName: z.string().optional(),
      storageQuotaMb: z.number().int().min(0).max(100_000_000).nullable().optional(), storageQuotaBytes: z.number().int().min(0).nullable().optional(), maxProjects: z.number().int().min(0).max(1_000_000).nullable().optional(),
    }));
    // `storageQuotaMb` (MiB) is the documented field; the byte spelling stays accepted. null = instance default, 0 = unlimited.
    const quotaBytes = body.storageQuotaMb !== undefined ? (body.storageQuotaMb === null ? null : body.storageQuotaMb * 1024 * 1024) : body.storageQuotaBytes;
    if ((body.disabled === true && !u.disabled) || (body.role === "user" && u.role === "admin")) lastAdminGuard(u);
    const changes: Record<string, unknown> = {};
    if (body.disabled !== undefined && body.disabled !== !!u.disabled) {
      auth.users.setDisabled(u.id, body.disabled);
      if (body.disabled) { auth.sessions.deleteAll(u.id); auth.clearSetupFor(u.id); auth.notifyAccessChanged(); }
      changes.disabled = body.disabled;
    }
    if (body.role !== undefined && body.role !== u.role) { auth.users.setRole(u.id, body.role); changes.role = body.role; }
    if (body.displayName !== undefined) {
      const name = validDisplayName(body.displayName);
      if (name !== u.display_name) { auth.users.setDisplayName(u.id, name); changes.displayName = name; }
    }
    if (quotaBytes !== undefined || body.maxProjects !== undefined) {
      auth.users.setLimits(u.id, { storageQuotaBytes: quotaBytes, maxProjects: body.maxProjects });
      if (quotaBytes !== undefined) changes.storageQuotaMb = quotaBytes === null ? null : Math.round(quotaBytes / (1024 * 1024));
      if (body.maxProjects !== undefined) changes.maxProjects = body.maxProjects;
      changes.quotaOverride = { from: { storageQuotaMb: u.storage_quota_bytes === null ? null : Math.round(u.storage_quota_bytes / (1024 * 1024)), maxProjects: u.max_projects } };
    }
    if (Object.keys(changes).length) auth.audit.log({ kind: "user_update", actorUserId: actorId(c), ip: ip(c), target: u.username, detail: changes });
    return c.json(view(auth.users.byId(u.id)!));
  });

  app.post("/api/admin/users/:id/reset-password", async (c) => {
    accountsOnly();
    const u = target(c);
    const temp = temporaryPassword();
    await auth.resetPassword(u.username, temp, { actorUserId: actorId(c), ip: ip(c) });
    return c.json({ ok: true, temporaryPassword: temp });
  });

  app.delete("/api/admin/users/:id", async (c) => {
    accountsOnly();
    const u = target(c);
    if (u.id === actorId(c)) throw new AppError(409, "cannot_delete_self", "You cannot delete your own account.");
    lastAdminGuard(u);
    const owned = auth.users.projectCount(u.id);
    const to = c.req.query("transferTo");
    let moved = 0;
    if (owned > 0) {
      if (!to) throw new AppError(409, "owns_projects", `The user owns ${owned} project(s). Pass ?transferTo=<userId> to hand them over.`, { projects: owned });
      const dest = auth.users.byId(to);
      if (!dest || dest.disabled || dest.id === u.id) throw new ValidationError("transferTo must be another enabled account.");
      moved = auth.users.transferProjects(u.id, dest.id);
    }
    auth.users.delete(u.id);
    auth.clearSetupFor(u.id);
    auth.notifyAccessChanged();
    auth.audit.log({ kind: "user_delete", actorUserId: actorId(c), ip: ip(c), target: u.username, detail: { id: u.id, transferredProjects: moved, transferTo: to ?? null } });
    return c.json({ ok: true, transferredProjects: moved });
  });
}
