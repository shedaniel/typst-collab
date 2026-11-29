import type { Database } from "bun:sqlite";
import type { MemberRole, ShareLinkInfo, SharePreset } from "@typst-collab/shared";
import { hashToken, newId, newToken } from "./tokens";

export interface ShareRow {
  id: string; project_id: string; token_hash: string; role: MemberRole; label: string | null; require_account: number; allow_clone: number;
  expires_at: number | null; revoked_at: number | null; max_uses: number | null; use_count: number; created_by: string | null; created_at: number; last_used_at: number | null;
}

export const PRESET_MS: Record<Exclude<SharePreset, "never">, number> = { "1h": 3600_000, "1d": 86_400_000, "7d": 7 * 86_400_000, "30d": 30 * 86_400_000 };

export type LinkStatus = ShareLinkInfo["status"];
export function linkStatus(r: ShareRow, now: number): LinkStatus {
  if (r.revoked_at) return "revoked";
  if (r.expires_at !== null && r.expires_at <= now) return "expired";
  if (r.max_uses !== null && r.use_count >= r.max_uses) return "exhausted";
  return "active";
}

/** `share_links` table. Only SHA-256 hashes of the tokens are stored. */
export class SharesRepo {
  constructor(private db: Database, private now: () => number) {}

  create(input: { projectId: string; role: MemberRole; label?: string | null; requireAccount: boolean; allowClone: boolean; expiresAt: number | null; maxUses: number | null; createdBy: string | null }): { row: ShareRow; token: string } {
    const token = newToken();
    const id = newId();
    this.db.query("INSERT INTO share_links (id, project_id, token_hash, role, label, require_account, allow_clone, expires_at, max_uses, use_count, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)")
      .run(id, input.projectId, hashToken(token), input.role, input.label ?? null, input.requireAccount ? 1 : 0, input.allowClone ? 1 : 0, input.expiresAt, input.maxUses, input.createdBy, this.now());
    return { row: this.byId(id)!, token };
  }

  byId = (id: string) => this.db.query<ShareRow, [string]>("SELECT * FROM share_links WHERE id = ?").get(id);
  byToken = (token: string) => this.db.query<ShareRow, [string]>("SELECT * FROM share_links WHERE token_hash = ?").get(hashToken(token));
  list = (projectId: string) => this.db.query<ShareRow, [string]>("SELECT * FROM share_links WHERE project_id = ? ORDER BY created_at DESC, rowid DESC").all(projectId);
  activeCount(projectId: string): number {
    const now = this.now();
    return this.db.query<{ n: number }, [string, number]>("SELECT COUNT(*) AS n FROM share_links WHERE project_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)").get(projectId, now)!.n;
  }
  guestCount(linkId: string): number {
    return this.db.query<{ n: number }, [string, number]>("SELECT COUNT(*) AS n FROM sessions WHERE guest_link_id = ? AND expires_at > ?").get(linkId, this.now())!.n;
  }

  update(id: string, f: { label?: string | null; role?: MemberRole; requireAccount?: boolean; allowClone?: boolean; expiresAt?: number | null; maxUses?: number | null; revoked?: true }) {
    const sets: string[] = [], args: (string | number | null)[] = [];
    const set = (col: string, v: string | number | null) => { sets.push(`${col} = ?`); args.push(v); };
    if (f.label !== undefined) set("label", f.label);
    if (f.role !== undefined) set("role", f.role);
    if (f.requireAccount !== undefined) set("require_account", f.requireAccount ? 1 : 0);
    if (f.allowClone !== undefined) set("allow_clone", f.allowClone ? 1 : 0);
    if (f.expiresAt !== undefined) set("expires_at", f.expiresAt);
    if (f.maxUses !== undefined) set("max_uses", f.maxUses);
    if (f.revoked) set("revoked_at", this.now());
    if (sets.length) this.db.query(`UPDATE share_links SET ${sets.join(", ")} WHERE id = ?`).run(...args, id);
  }

  /** Delete the link and end every guest session bound to it. */
  delete(id: string) {
    this.db.transaction(() => {
      this.db.query("DELETE FROM sessions WHERE guest_link_id = ?").run(id);
      this.db.query("DELETE FROM share_links WHERE id = ?").run(id);
    })();
  }
  /** End every guest session bound to the link (revoke / edit that makes guests invalid). */
  endGuests(id: string): number { return this.db.query("DELETE FROM sessions WHERE guest_link_id = ?").run(id).changes; }
  /** Count one use. Atomic: false (nothing changed) when `max_uses` is already reached. */
  markUsed(id: string): boolean {
    return this.db.query("UPDATE share_links SET use_count = use_count + 1, last_used_at = ? WHERE id = ? AND (max_uses IS NULL OR use_count < max_uses)").run(this.now(), id).changes === 1;
  }
}
