import type { Database } from "bun:sqlite";
import type { AuthSessionInfo } from "@typst-collab/shared";
import { hashToken, newToken } from "./tokens";

export const SESSION_TTL_MS = 30 * 24 * 3600_000;
export const MAX_SESSIONS_PER_USER = 10;
/** `last_seen_at`/`expires_at` are only rewritten (and the cookie re-issued) when older than this. */
const TOUCH_AFTER_MS = 5 * 60_000;
const REISSUE_COOKIE_AFTER_MS = 24 * 3600_000;

interface SessionRow {
  id_hash: string; user_id: string | null; created_at: number; last_seen_at: number; expires_at: number; ip: string | null; user_agent: string | null;
}
const shortId = (idHash: string) => idHash.slice(0, 16);

/** Server-side sessions (not JWTs). The cookie carries a random token; the table keeps only its SHA-256. */
export class SessionsRepo {
  constructor(private db: Database, private now: () => number) {}

  /** Create a session for `userId`, dropping the oldest ones beyond the per-user cap. */
  create(userId: string, meta: { ip?: string; userAgent?: string | null }): { token: string; idHash: string; expiresAt: number } {
    const token = newToken();
    const idHash = hashToken(token);
    const now = this.now();
    const expiresAt = now + SESSION_TTL_MS;
    this.db.transaction(() => {
      this.db.query("INSERT INTO sessions (id_hash, user_id, created_at, last_seen_at, expires_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(idHash, userId, now, now, expiresAt, meta.ip ?? null, meta.userAgent?.slice(0, 300) ?? null);
      this.db.query(
        "DELETE FROM sessions WHERE user_id = ? AND id_hash NOT IN (SELECT id_hash FROM sessions WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?)",
      ).run(userId, userId, MAX_SESSIONS_PER_USER);
    })();
    return { token, idHash, expiresAt };
  }

  /** Valid (unexpired) session of an enabled user for this cookie token; slides the expiry. `refreshCookie` = re-send Set-Cookie. */
  resolve(token: string): { idHash: string; userId: string; expiresAt: number; refreshCookie: boolean } | null {
    const idHash = hashToken(token);
    return this.resolveHash(idHash, true);
  }

  resolveHash(idHash: string, touch: boolean): { idHash: string; userId: string; expiresAt: number; refreshCookie: boolean } | null {
    const now = this.now();
    const row = this.db.query<SessionRow & { disabled: number }, [string]>(
      "SELECT s.*, u.disabled AS disabled FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ?",
    ).get(idHash);
    if (!row || !row.user_id || row.expires_at <= now || row.disabled) return null;
    let expiresAt = row.expires_at;
    let refreshCookie = false;
    if (touch && now - row.last_seen_at > TOUCH_AFTER_MS) {
      expiresAt = now + SESSION_TTL_MS;
      this.db.query("UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id_hash = ?").run(now, expiresAt, idHash);
      refreshCookie = now - row.last_seen_at > REISSUE_COOKIE_AFTER_MS;
    }
    return { idHash, userId: row.user_id, expiresAt, refreshCookie };
  }

  list(userId: string, currentHash?: string): AuthSessionInfo[] {
    const now = this.now();
    return this.db.query<SessionRow, [string, number]>("SELECT * FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY last_seen_at DESC").all(userId, now).map((r) => ({
      id: shortId(r.id_hash), current: r.id_hash === currentHash, createdAt: r.created_at, lastSeenAt: r.last_seen_at, expiresAt: r.expires_at, ip: r.ip, userAgent: r.user_agent,
    }));
  }

  /** Delete one session of `userId` by its public id; returns the full hash that was removed (to detect "current"). */
  deleteByShortId(userId: string, id: string): string | null {
    const row = this.db.query<{ id_hash: string }, [string, string]>("SELECT id_hash FROM sessions WHERE user_id = ? AND substr(id_hash, 1, 16) = ?").get(userId, id);
    if (!row) return null;
    this.db.query("DELETE FROM sessions WHERE id_hash = ?").run(row.id_hash);
    return row.id_hash;
  }
  deleteHash(idHash: string) { this.db.query("DELETE FROM sessions WHERE id_hash = ?").run(idHash); }
  /** Delete all sessions of a user, optionally keeping one. Returns how many were removed. */
  deleteAll(userId: string, exceptHash?: string): number {
    return this.db.query("DELETE FROM sessions WHERE user_id = ? AND id_hash != ?").run(userId, exceptHash ?? "").changes;
  }
  prune() { this.db.query("DELETE FROM sessions WHERE expires_at <= ?").run(this.now()); }
}
