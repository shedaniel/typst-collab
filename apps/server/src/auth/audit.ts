import type { Database } from "bun:sqlite";

export const AUDIT_RETENTION_MS = 90 * 24 * 3600_000;

export interface AuditEntry {
  kind: string;
  actorUserId?: string | null;
  ip?: string;
  target?: string | null;
  detail?: Record<string, unknown>;
}

/** Append-only audit trail (90 days). Never records secrets. */
export class AuditLog {
  constructor(private db: Database, private now: () => number) {}

  log(e: AuditEntry) {
    this.db.query("INSERT INTO audit_log (at, actor_user_id, actor_ip, kind, target, detail) VALUES (?, ?, ?, ?, ?, ?)")
      .run(this.now(), e.actorUserId ?? null, e.ip ?? null, e.kind, e.target ?? null, e.detail ? JSON.stringify(e.detail) : null);
  }

  list(opts: { limit?: number; kind?: string } = {}) {
    const rows = this.db.query<{ id: number; at: number; actor_user_id: string | null; actor_ip: string | null; kind: string; target: string | null; detail: string | null }, [string, string, number]>(
      "SELECT * FROM audit_log WHERE (? = '' OR kind = ?) ORDER BY id DESC LIMIT ?",
    ).all(opts.kind ?? "", opts.kind ?? "", Math.min(opts.limit ?? 100, 1000));
    return rows.map((r) => ({ id: r.id, at: r.at, actorUserId: r.actor_user_id, actorIp: r.actor_ip, kind: r.kind, target: r.target, detail: r.detail ? JSON.parse(r.detail) as Record<string, unknown> : null }));
  }

  /** Newest first. `before` is an exclusive id cursor; `since` (inclusive) / `until` (exclusive) are timestamps in ms. */
  query(o: { limit?: number; before?: number; kind?: string; actorUserId?: string; since?: number; until?: number } = {}) {
    type Row = { id: number; at: number; actor_user_id: string | null; actor_ip: string | null; kind: string; target: string | null; detail: string | null };
    const rows = this.db.query<Row, [number, string, string, string, string, number, number, number]>(
      "SELECT * FROM audit_log WHERE id < ? AND (? = '' OR kind = ?) AND (? = '' OR actor_user_id = ?) AND at >= ? AND at < ? ORDER BY id DESC LIMIT ?",
    ).all(o.before ?? Number.MAX_SAFE_INTEGER, o.kind ?? "", o.kind ?? "", o.actorUserId ?? "", o.actorUserId ?? "", o.since ?? 0, o.until ?? Number.MAX_SAFE_INTEGER, Math.min(Math.max(o.limit ?? 100, 1), 500));
    return rows.map((r) => ({
      id: r.id, at: r.at, actorUserId: r.actor_user_id, actorIp: r.actor_ip, kind: r.kind, target: r.target, detail: r.detail ? (JSON.parse(r.detail) as Record<string, unknown>) : null,
    }));
  }

  prune() { this.db.query("DELETE FROM audit_log WHERE at < ?").run(this.now() - AUDIT_RETENTION_MS); }
}
