import type { Context, Hono } from "hono";
import { z } from "zod";
import type { AdminTokenInfo, ApiTokenInfo } from "@typst-collab/shared";
import type { ProjectStore } from "../context";
import { AppError, NotFoundError, ValidationError } from "../core/errors";
import { json, serverOf } from "../core/http";
import { cleanTokenLabel } from "./agents";
import type { AuthService } from "./service";
import type { TokenRow } from "./tokens-repo";

/** API tokens for MCP agents: `/api/account/tokens` (own) and `/api/admin/tokens` (all). The secret is shown once, at creation. */
export function mountTokenRoutes(app: Hono, auth: AuthService, store: ProjectStore) {
  const accountsOnly = () => { if (auth.mode !== "accounts") throw new AppError(404, "auth_disabled", "Accounts are disabled on this server (AUTH_MODE=none)."); };
  const ip = (c: Context) => auth.clientIp(c.req.raw, serverOf(c));
  const label = (raw: string) => cleanTokenLabel(raw) ?? (() => { throw new ValidationError("label must be 1-40 characters without control characters"); })();

  const info = async (r: TokenRow, hideIp = false): Promise<ApiTokenInfo> => ({
    id: r.id, label: r.label, scope: r.scope, projectId: r.project_id, projectName: r.project_id ? ((await store.getProject(r.project_id))?.name ?? null) : null,
    createdAt: r.created_at, expiresAt: r.expires_at, lastUsedAt: r.last_used_at, lastUsedIp: hideIp ? null : r.last_used_ip, revokedAt: r.revoked_at, status: auth.tokens.status(r),
  });
  const adminInfo = async (r: TokenRow): Promise<AdminTokenInfo> => {
    const u = auth.users.byId(r.user_id);
    return { ...(await info(r, auth.config.showIps === "none")), userId: r.user_id, username: u?.username ?? "(deleted)", displayName: u?.display_name ?? "(deleted account)" };
  };
  const mine = (c: Context): TokenRow => {
    const r = auth.tokens.byId(c.req.param("id") ?? "");
    if (!r || r.user_id !== c.get("principal").userId) throw new NotFoundError("Token not found");
    return r;
  };

  app.get("/api/account/tokens", async (c) => {
    accountsOnly();
    return c.json(await Promise.all(auth.tokens.list(c.get("principal").userId!).map((r) => info(r))));
  });

  app.post("/api/account/tokens", async (c) => {
    accountsOnly();
    const p = c.get("principal");
    const b = await json(c, z.object({
      label: z.string(), scope: z.enum(["read", "write"]), projectId: z.string().nullable().optional(), expiresInDays: z.number().int().min(1).max(3650).nullable().optional(),
    }));
    const name = label(b.label);
    if (b.projectId && !auth.roleOf(p, b.projectId)) throw new NotFoundError("Project not found"); // a token can only be limited to a project you can open
    const max = auth.config.maxTokensPerUser;
    if (auth.tokens.activeCount(p.userId!) >= max) throw new AppError(409, "too_many_tokens", `You can have at most ${max} active API tokens. Revoke one first.`, { limit: max });
    const { row, token } = auth.tokens.create({
      userId: p.userId!, label: name, scope: b.scope, projectId: b.projectId ?? null, expiresAt: b.expiresInDays ? auth.now() + b.expiresInDays * 86_400_000 : null,
    });
    auth.audit.log({ kind: "token_create", actorUserId: p.userId, ip: ip(c), target: row.id, detail: { label: name, scope: b.scope, projectId: row.project_id, expiresAt: row.expires_at } });
    return c.json({ token, info: await info(row) }, 201);
  });

  app.patch("/api/account/tokens/:id", async (c) => {
    accountsOnly();
    const r = mine(c);
    const b = await json(c, z.object({ label: z.string() }).strict());
    const name = label(b.label);
    auth.tokens.setLabel(r.id, name);
    auth.audit.log({ kind: "token_update", actorUserId: r.user_id, ip: ip(c), target: r.id, detail: { label: name, from: r.label } });
    return c.json(await info(auth.tokens.byId(r.id)!));
  });

  const revokeOrRemove = (c: Context, r: TokenRow, by: "owner" | "admin") => {
    if (r.revoked_at) { auth.tokens.remove(r.id); return { removed: true }; } // deleting a revoked token removes its row
    auth.tokens.revoke(r.id);
    auth.audit.log({ kind: "token_revoke", actorUserId: c.get("principal").userId, ip: ip(c), target: r.id, detail: { label: r.label, owner: r.user_id, by } });
    return { removed: false };
  };
  app.delete("/api/account/tokens/:id", (c) => { accountsOnly(); revokeOrRemove(c, mine(c), "owner"); return c.json({ ok: true }); });

  app.get("/api/admin/tokens", async (c) => {
    accountsOnly();
    const who = c.req.query("user")?.trim();
    const u = who ? (auth.users.byId(who) ?? auth.users.byUsername(who)) : null;
    if (who && !u) return c.json([]);
    return c.json(await Promise.all(auth.tokens.listAll(u?.id).map(adminInfo)));
  });
  app.delete("/api/admin/tokens/:id", (c) => {
    accountsOnly();
    const r = auth.tokens.byId(c.req.param("id") ?? "");
    if (!r) throw new NotFoundError("Token not found");
    revokeOrRemove(c, r, "admin");
    return c.json({ ok: true });
  });
}
