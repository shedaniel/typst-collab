import type { Context, Hono } from "hono";
import { z } from "zod";
import { AppError, NotFoundError, ValidationError } from "../core/errors";
import { json, serverOf } from "../core/http";
import { USERNAME_RE } from "./config";
import { checkPassword } from "./passwords";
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
export async function createUser(auth: AuthService, input: CreateUserInput, actor?: { userId?: string | null; ip?: string }): Promise<{ user: UserRow; temporaryPassword?: string }> {
  const username = input.username.trim();
  if (!USERNAME_RE.test(username)) throw new ValidationError("Username must be 2-32 characters: letters, digits, '.', '_' or '-' (starting with a letter or digit).");
  if (auth.users.byUsername(username)) throw new AppError(409, "username_taken", "That username is already taken.");
  const displayName = (input.displayName ?? username).trim().slice(0, 40) || username;
  let password = input.password;
  let temp: string | undefined;
  if (password === undefined) password = temp = temporaryPassword();
  else {
    const problem = checkPassword(password, { username });
    if (problem) throw new AppError(400, "weak_password", problem.message, { reason: problem.code });
  }
  const user = auth.users.create({ username, displayName, passwordHash: await auth.passwords.hash(password), role: input.role ?? "user", mustChangePassword: temp !== undefined }, auth.now());
  auth.audit.log({ kind: "user_create", actorUserId: actor?.userId ?? null, ip: actor?.ip, target: user.username, detail: { id: user.id, role: user.role, temporaryPassword: temp !== undefined } });
  return { user, temporaryPassword: temp };
}

/** Admin-only user management: `/api/admin/users`. */
export function mountAdminRoutes(app: Hono, auth: AuthService) {
  const accountsOnly = () => { if (auth.mode !== "accounts") throw new AppError(404, "auth_disabled", "Accounts are disabled on this server (AUTH_MODE=none)."); };
  const ip = (c: Context) => auth.clientIp(c.req.raw, serverOf(c));
  const actorId = (c: Context) => c.get("principal").userId ?? null;
  const view = (u: UserRow) => toAdminUser(u, auth.users.projectCount(u.id));
  const target = (c: Context) => auth.users.byId(c.req.param("id") ?? "") ?? (() => { throw new NotFoundError("User not found"); })();
  const lastAdminGuard = (u: UserRow) => {
    if (u.role === "admin" && !u.disabled && auth.users.enabledAdmins() <= 1) throw new AppError(409, "last_admin", "That would leave the instance without an enabled administrator.");
  };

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
      disabled: z.boolean().optional(), role: z.enum(["user", "admin"]).optional(), displayName: z.string().min(1).max(40).optional(),
      storageQuotaBytes: z.number().int().min(0).nullable().optional(), maxProjects: z.number().int().min(0).nullable().optional(),
    }));
    if ((body.disabled === true && !u.disabled) || (body.role === "user" && u.role === "admin")) lastAdminGuard(u);
    const changes: Record<string, unknown> = {};
    if (body.disabled !== undefined && body.disabled !== !!u.disabled) {
      auth.users.setDisabled(u.id, body.disabled);
      if (body.disabled) { auth.sessions.deleteAll(u.id); auth.clearSetupFor(u.id); }
      changes.disabled = body.disabled;
    }
    if (body.role !== undefined && body.role !== u.role) { auth.users.setRole(u.id, body.role); changes.role = body.role; }
    if (body.displayName !== undefined && body.displayName.trim() !== u.display_name) { auth.users.setDisplayName(u.id, body.displayName.trim()); changes.displayName = body.displayName.trim(); }
    if (body.storageQuotaBytes !== undefined || body.maxProjects !== undefined) {
      auth.users.setLimits(u.id, body);
      if (body.storageQuotaBytes !== undefined) changes.storageQuotaBytes = body.storageQuotaBytes;
      if (body.maxProjects !== undefined) changes.maxProjects = body.maxProjects;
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
    auth.audit.log({ kind: "user_delete", actorUserId: actorId(c), ip: ip(c), target: u.username, detail: { id: u.id, transferredProjects: moved, transferTo: to ?? null } });
    return c.json({ ok: true, transferredProjects: moved });
  });
}
