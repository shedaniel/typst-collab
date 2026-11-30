import type { Database } from "bun:sqlite";
import type { MemberRole, ProjectMember, ProjectMembers, ProjectRole } from "@typst-collab/shared";
import { toUserRef, type UserRow } from "./users";
import type { Principal } from "./types";

/** Did `p` start the thread (author stamped by the server: `authorId`, or the account id of older threads)? */
export function sameAuthor(author: { userId?: string; authorId?: string; sessionId?: string; guest?: boolean }, p: Principal): boolean {
  // guests: bound to the guest SESSION (a display name is not an identity: a second guest may pick the same name, and renaming must not orphan comments)
  if (p.kind === "guest") return !!author.sessionId && author.sessionId === p.identity.sessionId;
  if (author.guest) return false;
  if (author.authorId && p.identity.authorId) return author.authorId === p.identity.authorId;
  return !!author.userId && author.userId === p.userId;
}

export interface RoleInfo { role: ProjectRole; viaAdmin: boolean }

/** Ownership and membership (`projects.owner_id`, `project_members`) and the role resolver. */
export class ProjectAccessRepo {
  constructor(private db: Database) {}

  /** `undefined` = no such project; `null` = ownerless. */
  ownerOf(projectId: string): string | null | undefined {
    const r = this.db.query<{ owner_id: string | null }, [string]>("SELECT owner_id FROM projects WHERE id = ?").get(projectId);
    return r ? r.owner_id : undefined;
  }

  memberRole(projectId: string, userId: string): MemberRole | null {
    return this.db.query<{ role: MemberRole }, [string, string]>("SELECT role FROM project_members WHERE project_id = ? AND user_id = ?").get(projectId, userId)?.role ?? null;
  }

  /**
   * `projectRole(principal, projectId)`: owner > editor > commenter > viewer, or null for no access. An admin is owner-equivalent on
   * every project (`viaAdmin` when they are neither owner nor member). Guests and tokens do not resolve yet (P2/P4): no access.
   */
  projectRole(p: Principal, projectId: string): RoleInfo | null {
    if (p.kind === "guest") return p.linkProjectId === projectId && p.linkRole ? { role: p.linkRole, viaAdmin: false } : null; // exactly the link's role
    if (p.kind === "token") {
      // the owner's CURRENT rights (removing the account's access removes the agent's), intersected with the token: one project at most, read-only = viewer
      if (!p.userId || (p.tokenProjectId && p.tokenProjectId !== projectId)) return null;
      const own = this.userRole(p.userId, false, projectId);
      return own && p.tokenScope === "read" ? { role: "viewer", viaAdmin: false } : own;
    }
    if (p.kind !== "user" || !p.userId) return null;
    return this.userRole(p.userId, p.isAdmin, projectId);
  }

  private userRole(userId: string, isAdmin: boolean, projectId: string): RoleInfo | null {
    const owner = this.ownerOf(projectId);
    if (owner === undefined) return isAdmin ? { role: "owner", viaAdmin: true } : null;
    if (owner === userId) return { role: "owner", viaAdmin: false };
    // an admin keeps full rights on every project, also when someone adds them as a member (a membership never lowers an admin)
    if (isAdmin) return { role: "owner", viaAdmin: true };
    const m = this.memberRole(projectId, userId);
    return m ? { role: m, viaAdmin: false } : null;
  }

  /** Roles on every project the user can see (admins: all, as owner-equivalent). */
  accessible(p: Principal): Map<string, RoleInfo & { ownerId: string | null }> {
    const out = new Map<string, RoleInfo & { ownerId: string | null }>();
    if (p.kind === "guest") {
      if (p.linkProjectId && p.linkRole) out.set(p.linkProjectId, { role: p.linkRole, viaAdmin: false, ownerId: this.ownerOf(p.linkProjectId) ?? null });
      return out;
    }
    if ((p.kind !== "user" && p.kind !== "token") || !p.userId) return out;
    const members = new Map(this.db.query<{ project_id: string; role: MemberRole }, [string]>("SELECT project_id, role FROM project_members WHERE user_id = ?").all(p.userId).map((r) => [r.project_id, r.role]));
    for (const r of this.db.query<{ id: string; owner_id: string | null }, []>("SELECT id, owner_id FROM projects").all()) {
      if (p.kind === "token" && p.tokenProjectId && p.tokenProjectId !== r.id) continue;
      const cap = (role: ProjectRole): ProjectRole => (p.kind === "token" && p.tokenScope === "read" ? "viewer" : role);
      if (r.owner_id === p.userId) out.set(r.id, { role: cap("owner"), viaAdmin: false, ownerId: r.owner_id });
      else if (p.isAdmin) out.set(r.id, { role: "owner", viaAdmin: true, ownerId: r.owner_id }); // a membership never lowers an admin
      else if (members.has(r.id)) out.set(r.id, { role: cap(members.get(r.id)!), viaAdmin: false, ownerId: r.owner_id });
    }
    return out;
  }

  members(projectId: string): ProjectMembers {
    const ownerId = this.ownerOf(projectId);
    const user = (id: string) => this.db.query<UserRow, [string]>("SELECT * FROM users WHERE id = ?").get(id);
    const owner = ownerId ? user(ownerId) : null;
    const rows = this.db.query<UserRow & { m_role: MemberRole; added_by: string | null; m_created: number; m_clone: number }, [string]>(
      "SELECT u.*, m.role AS m_role, m.added_by AS added_by, m.created_at AS m_created, m.allow_clone AS m_clone FROM project_members m JOIN users u ON u.id = m.user_id WHERE m.project_id = ? ORDER BY m.created_at, u.username",
    ).all(projectId);
    return {
      owner: owner ? toUserRef(owner) : null,
      members: rows.map((r): ProjectMember => ({ ...toUserRef(r), role: r.m_role, allowClone: r.m_clone === 1, addedBy: r.added_by, createdAt: r.m_created })),
    };
  }

  /** `allowClone` undefined keeps the stored flag (new rows: false). */
  setMember(projectId: string, userId: string, role: MemberRole, addedBy: string | null, now: number, allowClone?: boolean) {
    this.db.query("INSERT INTO project_members (project_id, user_id, role, added_by, created_at, allow_clone) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(project_id, user_id) DO UPDATE SET role = excluded.role, allow_clone = CASE WHEN ? THEN excluded.allow_clone ELSE allow_clone END")
      .run(projectId, userId, role, addedBy, now, allowClone ? 1 : 0, allowClone === undefined ? 0 : 1);
  }
  memberAllowClone(projectId: string, userId: string): boolean {
    return this.db.query<{ allow_clone: number }, [string, string]>("SELECT allow_clone FROM project_members WHERE project_id = ? AND user_id = ?").get(projectId, userId)?.allow_clone === 1;
  }
  removeMember(projectId: string, userId: string): boolean {
    return this.db.query("DELETE FROM project_members WHERE project_id = ? AND user_id = ?").run(projectId, userId).changes > 0;
  }
  setOwner(projectId: string, ownerId: string) {
    this.db.transaction(() => {
      this.db.query("UPDATE projects SET owner_id = ? WHERE id = ?").run(ownerId, projectId);
      this.db.query("DELETE FROM project_members WHERE project_id = ? AND user_id = ?").run(projectId, ownerId);
    })();
  }
  /** Give every ownerless project to `ownerId`. */
  adoptOrphans(ownerId: string): number {
    return this.db.query("UPDATE projects SET owner_id = ? WHERE owner_id IS NULL").run(ownerId).changes;
  }
}
