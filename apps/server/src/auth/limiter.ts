import type { Database } from "bun:sqlite";

const WINDOW_MS = 15 * 60_000;
const BASE_LOCK_MS = 60_000;
const MAX_LOCK_MS = 24 * 3600_000;
/** Lock-duration caps by kind of key: an owner who mistyped their password is never locked out for long, a flood from one address is. */
export const USER_LOCK_CAP_MS = 15 * 60_000;
export const IP_LOCK_CAP_MS = 60 * 60_000;

export interface Limit { max: number }
export type Gate = { allowed: true } | { allowed: false; retryAfterSec: number };

/**
 * Failed-attempt limiter with exponential lockout, persisted in `login_attempts` (survives restarts).
 * Per key: `max` failures within 15 minutes lock the key for 1 minute; every further failure after the lock expires
 * doubles the lock (progressive backoff, capped at `maxLockMs`: 15 minutes for address + username keys, 1 hour per address). A success clears
 * the key. The counter of a key that reached the lock stage is reset after a quiet period of one more cap.
 */
export class AttemptLimiter {
  constructor(private db: Database, private now: () => number) {}

  private row(key: string) {
    return this.db.query<{ count: number; first_at: number; locked_until: number }, [string]>("SELECT count, first_at, locked_until FROM login_attempts WHERE key = ?").get(key);
  }

  /** Is this key currently locked? (call before verifying a password) */
  check(key: string): Gate {
    const r = this.row(key);
    const now = this.now();
    if (r && r.locked_until > now) return { allowed: false, retryAfterSec: Math.ceil((r.locked_until - now) / 1000) };
    return { allowed: true };
  }

  /** Record a failure. Returns the lock that started with it (seconds), if any. */
  fail(key: string, max: number, maxLockMs = MAX_LOCK_MS): number | null {
    const now = this.now();
    const r = this.row(key);
    let count = 1, firstAt = now, lockedUntil = 0;
    if (r) {
      const stale = r.count >= max ? now > r.locked_until + maxLockMs : now - r.first_at > WINDOW_MS;
      if (!stale) { count = r.count + 1; firstAt = r.first_at; lockedUntil = r.locked_until; }
    }
    let startedLock: number | null = null;
    if (count >= max) {
      const lockMs = Math.min(BASE_LOCK_MS * 2 ** Math.min(count - max, 30), maxLockMs);
      lockedUntil = now + lockMs;
      startedLock = Math.ceil(lockMs / 1000);
    }
    this.db.query("INSERT INTO login_attempts (key, count, first_at, locked_until) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET count = excluded.count, first_at = excluded.first_at, locked_until = excluded.locked_until")
      .run(key, count, firstAt, lockedUntil);
    return startedLock;
  }

  clear(key: string) { this.db.query("DELETE FROM login_attempts WHERE key = ?").run(key); }
  /** Forget everything about a user's keys (CLI password reset). */
  clearMatching(like: string) { this.db.query("DELETE FROM login_attempts WHERE key LIKE ?").run(like); }
  prune() { this.db.query("DELETE FROM login_attempts WHERE locked_until < ? AND first_at < ?").run(this.now() - MAX_LOCK_MS, this.now() - MAX_LOCK_MS); }
}
