import type { Context, Hono } from "hono";
import { z } from "zod";
import type { AccountUsage, AdminProjectRow, AuditEntryInfo, EffectiveLimits, ProjectUsageInfo } from "@typst-collab/shared";
import { AppError, NotFoundError, ValidationError } from "../core/errors";
import { json, serverOf } from "../core/http";
import type { ProjectStoreImpl } from "../core/store";
import type { AuthService } from "./service";

const MIB = 1024 * 1024;
/** Audit kinds by what their `target` is (the audit rows themselves store only the raw string). */
const USER_TARGET_KINDS = new Set(["login_ok", "login_fail", "login_blocked", "lockout", "user_create", "user_update", "user_delete", "session_revoke_admin", "adopt_projects", "bootstrap_admin"]);
const PROJECT_TARGET_KINDS = new Set(["export_link", "member_set", "member_remove", "project_clone", "project_transfer", "share_create", "share_delete", "share_join", "usage_recompute", "version_delete", "version_prune", "invite_create"]);
const TOKEN_TARGET_KINDS = new Set(["token_create", "token_first_use", "token_revoke", "token_update"]);
const orNull = (n: number) => (n > 0 ? n : null);

/** Usage and limits: `/api/account/usage`, `/api/projects/:id/usage`, `/api/admin/projects`, `/api/admin/audit`, `/api/admin/usage/recompute`. */
export function mountUsageRoutes(app: Hono, auth: AuthService, core: ProjectStoreImpl) {
  const accountsOnly = () => { if (auth.mode !== "accounts") throw new AppError(404, "auth_disabled", "Accounts are disabled on this server (AUTH_MODE=none)."); };
  const ip = (c: Context) => auth.clientIp(c.req.raw, serverOf(c));
  const limitsOf = (): EffectiveLimits => {
    const v = auth.limits.values();
    return { maxUploadBytes: orNull(v.maxUploadMb * MIB), maxFilesPerProject: orNull(v.maxFilesPerProject), maxProjectBytes: orNull(v.maxProjectMb * MIB), maxDocBytes: orNull(v.maxDocMb * MIB) };
  };

  app.get("/api/account/usage", (c) => {
    accountsOnly();
    const p = c.get("principal");
    const s = auth.limits.ownerState(p.userId!);
    return c.json({
      usedBytes: s.usedBytes, limitBytes: orNull(s.limitBytes), level: s.level, projects: { count: s.projects, max: orNull(s.maxProjects) },
      byProject: core.usage.ownerProjects(p.userId!), limits: limitsOf(),
    } satisfies AccountUsage);
  });

  app.get("/api/projects/:id/usage", async (c) => {
    accountsOnly();
    const id = c.req.param("id");
    if (!(await core.getProject(id))) throw new NotFoundError("Project not found");
    const u = core.usage.ensure(id);
    const ownerId = auth.access.ownerOf(id);
    const owner = ownerId ? auth.users.byId(ownerId) : null;
    const s = ownerId ? auth.limits.ownerState(ownerId) : null;
    return c.json({
      projectId: id, assetBytes: u.assetBytes, textBytes: u.textBytes, versionBytes: u.versionBytes, totalBytes: u.totalBytes, fileCount: u.fileCount, updatedAt: u.updatedAt, limits: limitsOf(), versions: core.usage.versionBreakdown(id),
      owner: owner && s ? { id: owner.id, displayName: owner.display_name, usedBytes: s.usedBytes, limitBytes: orNull(s.limitBytes), level: s.level } : null,
    } satisfies ProjectUsageInfo);
  });

  // ---- admin overview of every project
  const SORTS: Record<string, string> = {
    updated: "p.updated_at DESC", size: "(COALESCE(u.asset_bytes,0) + COALESCE(u.text_bytes,0) + COALESCE(u.version_bytes,0)) DESC", files: "p.file_count DESC",
    name: "lower(p.name) ASC", owner: "lower(COALESCE(o.username, '')) ASC", created: "p.created_at DESC",
  };
  app.get("/api/admin/projects", (c) => {
    accountsOnly();
    core.docs.flushMeta();
    const q = (c.req.query("q") ?? "").trim().toLowerCase().slice(0, 100);
    const sort = c.req.query("sort") ?? "updated";
    if (!(sort in SORTS)) throw new ValidationError(`sort must be one of: ${Object.keys(SORTS).join(", ")}`);
    const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 200) || 200, 1), 1000);
    const offset = Math.max(Number(c.req.query("offset") ?? 0) || 0, 0);
    const like = `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    const where = "(? = '' OR lower(p.name) LIKE ? ESCAPE '\\' OR lower(COALESCE(o.username, '')) LIKE ? ESCAPE '\\' OR lower(COALESCE(o.display_name, '')) LIKE ? ESCAPE '\\' OR p.id = ?)";
    const base = `FROM projects p LEFT JOIN project_usage u ON u.project_id = p.id LEFT JOIN users o ON o.id = p.owner_id WHERE ${where}`;
    const args = [q, like, like, like, q] as const;
    const total = auth.db.query<{ n: number }, [string, string, string, string, string]>(`SELECT COUNT(*) AS n ${base}`).get(...args)!.n;
    const now = auth.now();
    const rows = auth.db.query<Record<string, number | string | null>, [number, string, string, string, string, string, number, number]>(
      `SELECT p.id, p.name, p.owner_id, o.display_name AS owner_name, p.created_at, p.updated_at, p.file_count,
        COALESCE(u.asset_bytes, 0) AS asset_bytes, COALESCE(u.text_bytes, 0) AS text_bytes, COALESCE(u.version_bytes, 0) AS version_bytes,
        (SELECT COUNT(*) FROM project_members m WHERE m.project_id = p.id) AS members,
        (SELECT COUNT(*) FROM share_links l WHERE l.project_id = p.id AND l.revoked_at IS NULL AND (l.expires_at IS NULL OR l.expires_at > ?)) AS links
       ${base} ORDER BY ${SORTS[sort]}, p.id LIMIT ? OFFSET ?`,
    ).all(now, ...args, limit, offset) as never[];
    const projects = (rows as Record<string, number | string | null>[]).map((r): AdminProjectRow => ({
      id: r.id as string, name: r.name as string, ownerId: r.owner_id as string | null, ownerName: r.owner_name as string | null, createdAt: r.created_at as number, updatedAt: r.updated_at as number,
      fileCount: r.file_count as number, assetBytes: r.asset_bytes as number, textBytes: r.text_bytes as number, versionBytes: r.version_bytes as number,
      totalBytes: (r.asset_bytes as number) + (r.text_bytes as number) + (r.version_bytes as number), memberCount: r.members as number, linkCount: r.links as number,
    }));
    return c.json({ projects, total });
  });

  app.post("/api/admin/usage/recompute", async (c) => {
    accountsOnly();
    const body = await json(c, z.object({ projectId: z.string().optional() }));
    const p = c.get("principal");
    let result: Record<string, unknown>;
    if (body.projectId) {
      if (!(await core.getProject(body.projectId))) throw new NotFoundError("Project not found");
      const u = core.usage.recompute(body.projectId);
      result = { ok: true, projectId: body.projectId, usage: u };
    } else result = { ok: true, scheduled: core.usage.scheduleAll() }; // processed one project per tick, off the request path
    auth.audit.log({ kind: "usage_recompute", actorUserId: p.userId, ip: ip(c), target: body.projectId ?? null });
    return c.json(result);
  });

  // ---- audit log
  app.get("/api/admin/audit", (c) => {
    accountsOnly();
    const num = (v: string | undefined, name: string) => { if (v === undefined || v === "") return undefined; const n = Number(v); if (!Number.isInteger(n) || n < 0) throw new ValidationError(`"${name}" must be a non-negative integer`); return n; };
    const limit = Math.min(num(c.req.query("limit"), "limit") ?? 100, 500) || 100;
    const before = num(c.req.query("before"), "before");
    const kind = c.req.query("kind")?.trim() || undefined;
    const actorRaw = c.req.query("actor")?.trim();
    const actorUserId = actorRaw ? (auth.users.byId(actorRaw) ?? auth.users.byUsername(actorRaw))?.id ?? "no-such-user" : undefined;
    const since = num(c.req.query("since"), "since"), until = num(c.req.query("until"), "until");
    const rows = auth.audit.query({ limit, before, kind, actorUserId, since, until });
    const hideIps = auth.config.showIps === "none";
    const names = new Map<string, AuditEntryInfo["actor"]>();
    const who = (id: string | null) => {
      if (!id) return null;
      if (!names.has(id)) { const u = auth.users.byId(id); names.set(id, u ? { id: u.id, username: u.username, displayName: u.display_name } : { id, username: "(deleted)", displayName: "(deleted account)" }); }
      return names.get(id)!;
    };
    // what `target` refers to, resolved now (names change, projects and accounts get deleted)
    const projectName = (id: string) => auth.db.query<{ name: string }, [string]>("SELECT name FROM projects WHERE id = ?").get(id)?.name ?? null;
    const entries = rows.map((r): AuditEntryInfo => {
      const targetKind = r.target === null ? null : USER_TARGET_KINDS.has(r.kind) ? "user" : PROJECT_TARGET_KINDS.has(r.kind) ? "project" : TOKEN_TARGET_KINDS.has(r.kind) ? "token" : "other";
      const tu = targetKind === "user" ? auth.users.byUsername(r.target!) : null;
      const detailProjects: Record<string, string | null> = {};
      for (const k of ["to", "projectId"]) { const v = r.detail?.[k]; if (typeof v === "string" && v) detailProjects[v] = projectName(v); }
      return {
        id: r.id, at: r.at, kind: r.kind, actor: who(r.actorUserId), actorIp: hideIps ? null : r.actorIp, target: r.target, detail: r.detail,
        targetKind, targetUser: tu ? { id: tu.id, username: tu.username, displayName: tu.display_name } : null,
        projectName: targetKind === "project" && r.target ? projectName(r.target) : null,
        ...(Object.keys(detailProjects).length ? { detailProjects } : {}),
      };
    });
    return c.json({ entries, nextBefore: rows.length === limit ? rows[rows.length - 1]!.id : null });
  });
}
