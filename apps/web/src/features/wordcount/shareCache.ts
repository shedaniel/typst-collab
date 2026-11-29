import type * as Y from "yjs";
import type { CountOptions } from "./count";
import { wordsByClientOf } from "./shares";

/**
 * Per-file words-by-client, cached until the file changes. Only the files marked dirty (a Y.Text event) are recomputed; names and
 * colours are not part of the cache (they are resolved when the shares are aggregated), so a recolour never recomputes anything.
 */
export class ShareCache {
  private cache = new Map<string, Record<number, number>>();
  /** How many files were (re)computed, for tests and diagnostics. */
  computed = 0;

  has(path: string) { return this.cache.has(path); }
  get(path: string) { return this.cache.get(path); }
  invalidate(path: string) { this.cache.delete(path); }
  clear() { this.cache.clear(); }
  forget(exists: (path: string) => boolean) { for (const k of [...this.cache.keys()]) if (!exists(k)) this.cache.delete(k); }

  ensure(path: string, ytext: Y.Text, opts: CountOptions): Record<number, number> {
    let hit = this.cache.get(path);
    if (!hit) { hit = wordsByClientOf(ytext, path, opts); this.computed++; this.cache.set(path, hit); }
    return hit;
  }
}
