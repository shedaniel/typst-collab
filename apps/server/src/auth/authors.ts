import type { Context, Hono } from "hono";
import { z } from "zod";
import * as Y from "yjs";
import { getAuthors, type AuthorInfo, type ProjectAuthor, type ProjectAuthorAlias, type ProjectAuthors } from "@typst-collab/shared";
import { AppError, NotFoundError } from "../core/errors";
import { json, serverOf } from "../core/http";
import type { ProjectStoreImpl } from "../core/store";
import type { AuthService } from "./service";

/** The synthetic author of text nobody tracked (before authorship tracking, REST / server writes). Same key the web app uses. */
export const SERVER_AUTHOR_ID = "~server";
export const UNKNOWN_AUTHOR_ID = "~unknown";

const AGENT_NAME = / \(agent\)$/;
const clean = (s: unknown, max = 60) => (typeof s === "string" ? s.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max) : "");
const authorIdOf = (i: AuthorInfo) => i.id ?? `n:${i.name}`;

function kindOf(id: string, info: { kind?: string; name?: string }): ProjectAuthor["kind"] {
  if (id === SERVER_AUTHOR_ID) return "server";
  if (id === UNKNOWN_AUTHOR_ID) return "unknown";
  if (id.startsWith("u:")) return "account";
  if (id.startsWith("agent:") || info.kind === "agent" || AGENT_NAME.test(info.name ?? "")) return "agent";
  if (id.startsWith("g:")) return "guest";
  return "human";
}

/** Every author of the document: the `authors` map (the entry written last per id wins), PermanentUserData names without an entry, the server bucket. */
export function listDocAuthors(doc: Y.Doc, userName: (userId: string) => { name: string; icon: string; color: string } | null): ProjectAuthor[] {
  const best = new Map<string, AuthorInfo>();
  for (const [, info] of getAuthors(doc).entries()) {
    const id = authorIdOf(info);
    const cur = best.get(id);
    if (!cur || (info.at ?? 0) > (cur.at ?? 0)) best.set(id, info);
  }
  const out = new Map<string, ProjectAuthor>();
  for (const [id, info] of best) {
    const name = clean(info.name);
    const kind = name ? kindOf(id, info) : "unknown";
    const user = kind === "account" ? userName(id.slice(2)) : null; // accounts: the CURRENT profile, not what the document remembers
    out.set(id, {
      id, name: user?.name ?? (name || "Unknown"), icon: user?.icon ?? clean(info.icon, 20) ?? "fox", color: user?.color ?? (/^#[0-9a-fA-F]{6}$/.test(info.color ?? "") ? info.color : "#8b8f98"),
      kind, ...(kind === "account" ? { userId: id.slice(2) } : {}), ...(kind === "agent" && info.ownerName ? { ownerName: clean(info.ownerName) } : {}), ...(info.at ? { lastSeenAt: info.at } : {}),
    });
  }
  // names from Y.PermanentUserData that the `authors` map does not know (older sessions): name-keyed ids
  for (const name of doc.getMap("users").keys()) {
    const n = clean(name);
    const id = `n:${n}`;
    if (!n || out.has(id)) continue;
    out.set(id, { id, name: n, icon: "fox", color: "#8b8f98", kind: kindOf(id, { name: n }) });
  }
  out.set(SERVER_AUTHOR_ID, { id: SERVER_AUTHOR_ID, name: "Server / agent", icon: "robot", color: "#8b8f98", kind: "server" });
  const order = { account: 0, human: 1, guest: 2, agent: 3, server: 4, unknown: 5 } as const;
  return [...out.values()].sort((a, b) => order[a.kind] - order[b.kind] || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

interface AliasRow { project_id: string; from_id: string; to_user_id: string | null; to_author_id: string | null; created_by: string | null; created_at: number }

/** Author aliases (docs/AUTH.md section 17): `GET /api/projects/:id/authors`, `PUT .../authors/aliases`, `DELETE .../authors/aliases/:fromId`. */
export function mountAuthorRoutes(app: Hono, auth: AuthService, core: ProjectStoreImpl) {
  const db = auth.db;
  const accounts = auth.mode === "accounts";
  const ip = (c: Context) => auth.clientIp(c.req.raw, serverOf(c));
  const profile = (userId: string) => { const u = auth.users.byId(userId); return u ? { name: u.display_name, icon: u.icon, color: u.color } : null; };

  const rows = (projectId: string) => db.query<AliasRow, [string]>("SELECT * FROM project_author_aliases WHERE project_id = ? ORDER BY created_at, from_id").all(projectId);
  const rowOf = (projectId: string, fromId: string) => db.query<AliasRow, [string, string]>("SELECT * FROM project_author_aliases WHERE project_id = ? AND from_id = ?").get(projectId, fromId);
  const targetOf = (r: AliasRow) => (r.to_user_id ? { userId: r.to_user_id } : { authorId: r.to_author_id! });

  const authorsOf = (projectId: string): ProjectAuthor[] => {
    const l = core.docs.acquire(projectId);
    try { return listDocAuthors(l.doc, profile); } finally { core.docs.release(l); }
  };

  const view = (projectId: string): ProjectAuthors => {
    const authors = authorsOf(projectId);
    const byId = new Map(authors.map((a) => [a.id, a]));
    const aliases = rows(projectId).map((r): ProjectAuthorAlias => {
      const u = r.to_user_id ? profile(r.to_user_id) : null;
      const a = r.to_author_id ? byId.get(r.to_author_id) : undefined;
      const t = u ?? a;
      return {
        fromId: r.from_id, ...(r.to_user_id ? { toUserId: r.to_user_id } : { toAuthorId: r.to_author_id! }),
        ...(t ? { toName: t.name, toIcon: t.icon, toColor: t.color } : {}), createdBy: r.created_by, createdAt: r.created_at,
      };
    });
    return { authors, aliases };
  };

  /** Follow existing aliases from an author id to its final id (stored aliases are one hop, but never trust that blindly). */
  const finalOf = (projectId: string, id: string, aliases: Map<string, string>): string => {
    const seen = new Set<string>();
    let cur = id;
    while (aliases.has(cur) && !seen.has(cur)) { seen.add(cur); cur = aliases.get(cur)!; }
    return cur;
  };
  const aliasMap = (projectId: string) => new Map(rows(projectId).map((r) => [r.from_id, r.to_user_id ? `u:${r.to_user_id}` : r.to_author_id!]));

  const change = (c: Context, projectId: string, fromId: string, to: { userId: string } | { authorId: string } | null): ProjectAuthors => {
    const p = c.get("principal");
    const role = auth.roleOf(p, projectId)?.role ?? null;
    const previous = rowOf(projectId, fromId);
    if (to === null) {
      if (previous) {
        db.query("DELETE FROM project_author_aliases WHERE project_id = ? AND from_id = ?").run(projectId, fromId);
        auth.audit.log({ kind: "author_alias_clear", actorUserId: p.userId, ip: ip(c), target: projectId, detail: { from: fromId, previous: targetOf(previous), actorRole: role } });
        emit(projectId);
      }
      return view(projectId);
    }

    const authors = authorsOf(projectId);
    const byId = new Map(authors.map((a) => [a.id, a]));
    const source = byId.get(fromId);
    if (!source) throw new AppError(404, "author_not_found", "That author is not part of this project.");
    if (source.kind === "account" || source.kind === "agent") throw new AppError(403, "author_not_reassignable", source.kind === "account" ? "Text written by a signed-in account cannot be re-assigned to someone else." : "Text written by an agent cannot be re-assigned.");

    // the target, as a final author id (`u:<userId>` for accounts)
    let toUser: string | null = null, toAuthor: string | null = null;
    const asUser = "userId" in to ? to.userId : to.authorId.startsWith("u:") ? to.authorId.slice(2) : null;
    if (asUser !== null) {
      if (!accounts) throw new AppError(400, "invalid_alias_target", "Accounts are disabled on this server: assign to another author instead.");
      const u = auth.users.byId(asUser);
      if (!u || u.disabled) throw new AppError(404, "user_not_found", "No such (enabled) user.");
      if (!(u.role === "admin" || auth.access.ownerOf(projectId) === u.id || auth.access.memberRole(projectId, u.id))) throw new AppError(400, "target_not_on_project", "That user is not the owner or a member of this project (add them first).");
      toUser = u.id;
    } else {
      const t = byId.get((to as { authorId: string }).authorId);
      if (!t || t.kind === "agent" || t.kind === "server" || t.kind === "unknown") throw new AppError(400, "invalid_alias_target", "Text can only be assigned to a person: an account, or another older human / guest author of this project.");
      toAuthor = t.id;
    }
    const aliases = aliasMap(projectId);
    const finalTarget = finalOf(projectId, toUser ? `u:${toUser}` : toAuthor!, aliases);
    if (finalTarget === fromId) throw new AppError(409, "alias_cycle", "That would make an author an alias of itself.");

    const now = auth.now();
    const store = (fromKey: string, tu: string | null, ta: string | null, at: number, by: string | null) =>
      db.query("INSERT INTO project_author_aliases (project_id, from_id, to_user_id, to_author_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(project_id, from_id) DO UPDATE SET to_user_id = excluded.to_user_id, to_author_id = excluded.to_author_id, created_by = excluded.created_by, created_at = excluded.created_at")
        .run(projectId, fromKey, tu, ta, by, at);
    const final = finalTarget.startsWith("u:") ? { user: finalTarget.slice(2), author: null } : { user: null, author: finalTarget };
    const same = previous && previous.to_user_id === final.user && previous.to_author_id === final.author;
    if (same) return view(projectId); // idempotent
    db.transaction(() => {
      store(fromId, final.user, final.author, now, p.userId ?? null);
      // anything that pointed at `fromId` now points at the new final target (no chains)
      for (const [other, target] of aliases) if (other !== fromId && target === fromId) store(other, final.user, final.author, now, p.userId ?? null);
    })();
    auth.audit.log({ kind: "author_alias_set", actorUserId: p.userId, ip: ip(c), target: projectId, detail: { from: fromId, to: final.user ? { userId: final.user } : { authorId: final.author }, previous: previous ? targetOf(previous) : null, actorRole: role } });
    emit(projectId);
    return view(projectId);
  };

  const emit = (projectId: string) => core.activity.emit({ id: `au${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, projectId, at: Date.now(), kind: "authors", actor: null, detail: "author aliases changed" });

  app.get("/api/projects/:id/authors", async (c) => {
    const id = c.req.param("id");
    if (!(await core.getProject(id))) throw new NotFoundError("Project not found");
    return c.json(view(id));
  });

  app.put("/api/projects/:id/authors/aliases", async (c) => {
    const id = c.req.param("id");
    if (!(await core.getProject(id))) throw new NotFoundError("Project not found");
    const b = await json(c, z.object({
      fromId: z.string().min(1).max(300),
      to: z.union([z.object({ userId: z.string().min(1).max(100) }).strict(), z.object({ authorId: z.string().min(1).max(300) }).strict(), z.null()]),
    }).strict());
    return c.json(change(c, id, b.fromId, b.to));
  });

  app.delete("/api/projects/:id/authors/aliases/:fromId", async (c) => {
    const id = c.req.param("id");
    if (!(await core.getProject(id))) throw new NotFoundError("Project not found");
    return c.json(change(c, id, c.req.param("fromId"), null));
  });
}
