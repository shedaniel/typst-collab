/** In-memory sliding-window limiter for cheap public endpoints (resolve link, register, lookup). Resets on restart (the DB-backed lockout is for passwords). */
export class RateWindow {
  private hits = new Map<string, number[]>();
  constructor(private now: () => number) {}

  /** Count one hit; `ok: false` when more than `max` hits happened within `windowMs` (the hit is still counted). */
  hit(key: string, max: number, windowMs: number): { ok: true; remaining: number; resetSec: number } | { ok: false; retryAfterSec: number } {
    const t = this.now();
    const list = (this.hits.get(key) ?? []).filter((x) => t - x < windowMs);
    list.push(t);
    this.hits.set(key, list);
    if (this.hits.size > 5000) for (const [k, v] of this.hits) if (!v.some((x) => t - x < windowMs)) this.hits.delete(k);
    return list.length <= max ? { ok: true, remaining: max - list.length, resetSec: Math.max(1, Math.ceil((list[0]! + windowMs - t) / 1000)) } : { ok: false, retryAfterSec: Math.max(1, Math.ceil((list[0]! + windowMs - t) / 1000)) };
  }
}
