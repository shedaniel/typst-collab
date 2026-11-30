import type { Database } from "bun:sqlite";
import type { MemberRole } from "@typst-collab/shared";
import { hashToken, newId, newToken } from "./tokens";

export interface InviteRow {
  id: string; token_hash: string; created_by: string | null; kind: "user" | "admin"; expires_at: number; used_by: string | null; used_at: number | null;
  note: string | null; project_id: string | null; project_role: MemberRole | null; created_at: number | null;
}

/** `invites` table (account creation without e-mail). Single use; only the token hash is stored. */
export class InvitesRepo {
  constructor(private db: Database, private now: () => number) {}

  create(i: { kind: "user" | "admin"; createdBy: string | null; expiresAt: number; note?: string | null; projectId?: string | null; projectRole?: MemberRole | null }): { row: InviteRow; token: string } {
    const token = newToken();
    const id = newId();
    this.db.query("INSERT INTO invites (id, token_hash, created_by, kind, expires_at, note, project_id, project_role, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, hashToken(token), i.createdBy, i.kind, i.expiresAt, i.note ?? null, i.projectId ?? null, i.projectRole ?? null, this.now());
    return { row: this.byId(id)!, token };
  }
  byId = (id: string) => this.db.query<InviteRow, [string]>("SELECT * FROM invites WHERE id = ?").get(id);
  byToken = (token: string) => this.db.query<InviteRow, [string]>("SELECT * FROM invites WHERE token_hash = ?").get(hashToken(token));
  list = (createdBy?: string) => (createdBy
    ? this.db.query<InviteRow, [string]>("SELECT * FROM invites WHERE created_by = ? ORDER BY rowid DESC").all(createdBy)
    : this.db.query<InviteRow, []>("SELECT * FROM invites ORDER BY rowid DESC").all());
  delete(id: string) { this.db.query("DELETE FROM invites WHERE id = ?").run(id); }

  status(r: InviteRow): "active" | "used" | "expired" {
    return r.used_at ? "used" : r.expires_at <= this.now() ? "expired" : "active";
  }
  setUsedBy(id: string, userId: string) { this.db.query("UPDATE invites SET used_by = ? WHERE id = ?").run(userId, id); }
  /** Undo `consume` (the registration failed after the invite was taken). */
  release(id: string) { this.db.query("UPDATE invites SET used_by = NULL, used_at = NULL WHERE id = ?").run(id); }
  /** Atomically consume: true for exactly one caller. */
  consume(id: string, userId: string | null): boolean {
    return this.db.query("UPDATE invites SET used_by = ?, used_at = ? WHERE id = ? AND used_at IS NULL AND expires_at > ?").run(userId, this.now(), id, this.now()).changes === 1;
  }
}
