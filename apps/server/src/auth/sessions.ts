import type { Database } from "bun:sqlite";
import type { AuthSessionInfo } from "@typst-collab/shared";
import { hashToken, newToken } from "./tokens";

export const SESSION_TTL_MS = 30 * 24 * 3600_000;
/** Guests (share-link sessions) expire after 7 days without use. */
export const GUEST_TTL_MS = 7 * 24 * 3600_000;
export const MAX_SESSIONS_PER_USER = 10;
/** `last_seen_at`/`expires_at` are only rewritten (and the cookie re-issued) when older than this. */
const TOUCH_AFTER_MS = 5 * 60_000;
const REISSUE_COOKIE_AFTER_MS = 24 * 3600_000;

interface SessionRow {
  id_hash: string; user_id: string | null; guest_link_id: string | null; guest_name: string | null; guest_icon: string | null; guest_color: string | null;
  created_at: number; last_seen_at: number; expires_at: number; ip: string | null; user_agent: string | null;
}
export const shortId = (idHash: string) => idHash.slice(0, 16);

export interface ResolvedSession {
  idHash: string;
  expiresAt: number;
  refreshCookie: boolean;
  /** Account session. */
  userId?: string;
  /** Guest session bound to a share link. */
  guest?: { linkId: string; name: string; icon: string; color: string };
}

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

  /** A guest session bound to a share link (name/icon/colour are stable for the session). */
  createGuest(linkId: string, guest: { name: string; icon: string; color: string }, meta: { ip?: string; userAgent?: string | null }): { token: string; idHash: string; expiresAt: number } {
    const token = newToken();
    const idHash = hashToken(token);
    const now = this.now();
    const expiresAt = now + GUEST_TTL_MS;
    this.db.query("INSERT INTO sessions (id_hash, user_id, guest_link_id, guest_name, guest_icon, guest_color, created_at, last_seen_at, expires_at, ip, user_agent) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(idHash, linkId, guest.name, guest.icon, guest.color, now, now, expiresAt, meta.ip ?? null, meta.userAgent?.slice(0, 300) ?? null);
    return { token, idHash, expiresAt };
  }

  /** Valid (unexpired) session for this cookie token; slides the expiry. `refreshCookie` = re-send Set-Cookie. */
  resolve(token: string): ResolvedSession | null {
    return this.resolveHash(hashToken(token), true);
  }

  /**
   * Account sessions need an enabled user; guest sessions need a live link (not revoked, not expired, not switched to `require_account`).
   * Everything is checked on every call, so revoking a link or disabling a user takes effect on the next request / re-validation.
   */
  resolveHash(idHash: string, touch: boolean): ResolvedSession | null {
    const now = this.now();
    const row = this.db.query<SessionRow & { u_disabled: number | null; u_exists: number | null; l_ok: number | null }, [number, string]>(
      `SELECT s.*, u.disabled AS u_disabled, u.id AS u_exists,
        (SELECT 1 FROM share_links l WHERE l.id = s.guest_link_id AND l.revoked_at IS NULL AND l.require_account = 0 AND (l.expires_at IS NULL OR l.expires_at > ?)) AS l_ok
       FROM sessions s LEFT JOIN users u ON u.id = s.user_id WHERE s.id_hash = ?`,
    ).get(now, idHash);
    if (!row || row.expires_at <= now) return null;
    const guest = row.user_id === null;
    if (guest ? !row.guest_link_id || !row.l_ok : !row.u_exists || row.u_disabled) return null;
    let expiresAt = row.expires_at;
    let refreshCookie = false;
    if (touch && now - row.last_seen_at > TOUCH_AFTER_MS) {
      expiresAt = now + (guest ? GUEST_TTL_MS : SESSION_TTL_MS);
      this.db.query("UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id_hash = ?").run(now, expiresAt, idHash);
      refreshCookie = now - row.last_seen_at > REISSUE_COOKIE_AFTER_MS;
    }
    return guest
      ? { idHash, expiresAt, refreshCookie, guest: { linkId: row.guest_link_id!, name: row.guest_name ?? "Guest", icon: row.guest_icon ?? "owl", color: row.guest_color ?? "#6b7280" } }
      : { idHash, expiresAt, refreshCookie, userId: row.user_id! };
  }

  /** Why does this session no longer resolve? (for the "session ended" notice of long-lived connections) */
  endState(idHash: string): "missing" | "expired" | "user-disabled" | "link-expired" | "link-revoked" | "link-account-only" | "ok" {
    const now = this.now();
    const row = this.db.query<SessionRow & { u_disabled: number | null; u_exists: string | null }, [string]>(
      "SELECT s.*, u.disabled AS u_disabled, u.id AS u_exists FROM sessions s LEFT JOIN users u ON u.id = s.user_id WHERE s.id_hash = ?",
    ).get(idHash);
    if (!row) return "missing";
    if (row.expires_at <= now) return "expired";
    if (row.user_id) return !row.u_exists ? "missing" : row.u_disabled ? "user-disabled" : "ok";
    const link = this.db.query<{ revoked_at: number | null; expires_at: number | null; require_account: number }, [string]>("SELECT revoked_at, expires_at, require_account FROM share_links WHERE id = ?").get(row.guest_link_id ?? "");
    if (!link) return "missing";
    if (link.revoked_at) return "link-revoked";
    if (link.expires_at !== null && link.expires_at <= now) return "link-expired";
    return link.require_account ? "link-account-only" : "ok";
  }

  /** Guest profile change (name, icon, colour). */
  updateGuest(idHash: string, g: { name: string; icon: string; color: string }) {
    this.db.query("UPDATE sessions SET guest_name = ?, guest_icon = ?, guest_color = ? WHERE id_hash = ? AND user_id IS NULL").run(g.name, g.icon, g.color, idHash);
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
  prune() {
    const now = this.now();
    this.db.query("DELETE FROM sessions WHERE expires_at <= ?").run(now);
    // guests of links that were revoked, expired or deleted
    this.db.query("DELETE FROM sessions WHERE user_id IS NULL AND NOT EXISTS (SELECT 1 FROM share_links l WHERE l.id = sessions.guest_link_id AND l.revoked_at IS NULL AND (l.expires_at IS NULL OR l.expires_at > ?))").run(now);
  }
}
