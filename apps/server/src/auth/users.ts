import type { Database } from "bun:sqlite";
import { AVATAR_ICONS, IDENTITY_COLORS, type AdminUser, type AuthUser, type InstanceRole, type UserRef } from "@typst-collab/shared";
import { newId } from "./tokens";

export interface UserRow {
  id: string; username: string; display_name: string; password_hash: string; role: InstanceRole; disabled: number;
  must_change_password: number; icon: string; color: string; created_at: number; last_login_at: number | null;
  storage_quota_bytes: number | null; max_projects: number | null;
}

export const toAuthUser = (r: UserRow): AuthUser => ({
  id: r.id, username: r.username, displayName: r.display_name, role: r.role, icon: r.icon, color: r.color,
  mustChangePassword: r.must_change_password === 1, createdAt: r.created_at, lastLoginAt: r.last_login_at,
});
export const toAdminUser = (r: UserRow, projectCount: number, eff: { usedBytes: number; storageBytes: number; maxProjects: number }): AdminUser => ({
  ...toAuthUser(r), disabled: r.disabled === 1, projectCount, storageQuotaBytes: r.storage_quota_bytes, storageQuotaMb: r.storage_quota_bytes === null ? null : Math.round(r.storage_quota_bytes / (1024 * 1024)),
  maxProjects: r.max_projects, usedBytes: eff.usedBytes, effectiveStorageBytes: eff.storageBytes > 0 ? eff.storageBytes : null, effectiveMaxProjects: eff.maxProjects > 0 ? eff.maxProjects : null,
});
export const toUserRef = (r: Pick<UserRow, "id" | "username" | "display_name" | "icon" | "color">): UserRef =>
  ({ id: r.id, username: r.username, displayName: r.display_name, icon: r.icon, color: r.color });

const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(Math.random() * xs.length)]!;

/** `users` table. Every call reads SQLite (the CLI is a second process that changes users behind the server's back). */
export class UsersRepo {
  constructor(private db: Database) {}

  byId = (id: string) => this.db.query<UserRow, [string]>("SELECT * FROM users WHERE id = ?").get(id);
  byUsername = (username: string) => this.db.query<UserRow, [string]>("SELECT * FROM users WHERE username = ?").get(username);
  count = () => this.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM users").get()!.n;

  create(input: { username: string; displayName?: string; passwordHash: string; role: InstanceRole; mustChangePassword: boolean }, now = Date.now()): UserRow {
    const id = newId();
    this.db.query("INSERT INTO users (id, username, display_name, password_hash, role, disabled, must_change_password, icon, color, created_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?)")
      .run(id, input.username, input.displayName ?? input.username, input.passwordHash, input.role, input.mustChangePassword ? 1 : 0, pick(AVATAR_ICONS), pick(IDENTITY_COLORS), now);
    return this.byId(id)!;
  }

  setPassword(id: string, passwordHash: string, mustChange: boolean) {
    this.db.query("UPDATE users SET password_hash = ?, must_change_password = ? WHERE id = ?").run(passwordHash, mustChange ? 1 : 0, id);
  }
  setDisabled(id: string, disabled: boolean) { this.db.query("UPDATE users SET disabled = ? WHERE id = ?").run(disabled ? 1 : 0, id); }
  touchLogin(id: string, now: number) { this.db.query("UPDATE users SET last_login_at = ? WHERE id = ?").run(now, id); }

  projectCount = (id: string) => this.db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM projects WHERE owner_id = ?").get(id)!.n;
  enabledAdmins = () => this.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND disabled = 0").get()!.n;
  setRole(id: string, role: InstanceRole) { this.db.query("UPDATE users SET role = ? WHERE id = ?").run(role, id); }
  setDisplayName(id: string, name: string) { this.db.query("UPDATE users SET display_name = ? WHERE id = ?").run(name, id); }
  setProfile(id: string, p: { displayName?: string; icon?: string; color?: string }) {
    if (p.displayName !== undefined) this.db.query("UPDATE users SET display_name = ? WHERE id = ?").run(p.displayName, id);
    if (p.icon !== undefined) this.db.query("UPDATE users SET icon = ? WHERE id = ?").run(p.icon, id);
    if (p.color !== undefined) this.db.query("UPDATE users SET color = ? WHERE id = ?").run(p.color, id);
  }
  setLimits(id: string, l: { storageQuotaBytes?: number | null; maxProjects?: number | null }) {
    if (l.storageQuotaBytes !== undefined) this.db.query("UPDATE users SET storage_quota_bytes = ? WHERE id = ?").run(l.storageQuotaBytes, id);
    if (l.maxProjects !== undefined) this.db.query("UPDATE users SET max_projects = ? WHERE id = ?").run(l.maxProjects, id);
  }
  /** Delete the account; its sessions, memberships and tokens go with it (cascade). Projects must have been transferred. */
  delete(id: string) { this.db.query("DELETE FROM users WHERE id = ?").run(id); }
  transferProjects(from: string, to: string): number {
    return this.db.transaction(() => {
      this.db.query("DELETE FROM project_members WHERE user_id = ? AND project_id IN (SELECT id FROM projects WHERE owner_id = ?)").run(to, from);
      return this.db.query("UPDATE projects SET owner_id = ? WHERE owner_id = ?").run(to, from).changes;
    })();
  }

  /** Prefix search (username, display name or a word of it) over enabled accounts, for the "add people" box. */
  search(q: string, exceptId: string | null, limit = 10): UserRow[] {
    const esc = q.toLowerCase().replace(/[\\%_]/g, (m) => `\\${m}`);
    return this.db.query<UserRow, [string | null, string, string, string, string, number]>(
      "SELECT * FROM users WHERE disabled = 0 AND (? IS NULL OR id != ?) AND (lower(username) LIKE ? ESCAPE '\\' OR lower(display_name) LIKE ? ESCAPE '\\' OR lower(display_name) LIKE ? ESCAPE '\\') ORDER BY username LIMIT ?",
    ).all(exceptId, exceptId ?? "", `${esc}%`, `${esc}%`, `% ${esc}%`, limit) as UserRow[];
  }

  /** The earliest-created enabled admin (owner of ownerless projects). */
  firstAdmin = () => this.db.query<UserRow, []>("SELECT * FROM users WHERE role = 'admin' AND disabled = 0 ORDER BY created_at, rowid LIMIT 1").get();
  list = () => this.db.query<UserRow, []>("SELECT * FROM users ORDER BY created_at, rowid").all();
}
