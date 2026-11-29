/**
 * A small least-recently-used map scoped by project, optionally mirrored to a Storage (sessionStorage) so positions
 * survive a reload within the session. Keys are (projectId, path); a path may be a file or a folder prefix for rename/remove.
 */
type Storageish = Pick<Storage, "getItem" | "setItem">;

const SEP = "\u0000";
const keyOf = (projectId: string, path: string) => `${projectId}${SEP}${path}`;
const under = (p: string, dir: string) => p === dir || p.startsWith(dir + "/");

export class LruStore<T> {
  private map = new Map<string, T>();
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private opts: { max: number; storage?: Storageish | null; storageKey?: string; flushMs?: number }) {
    try {
      const raw = opts.storage?.getItem(opts.storageKey ?? "");
      if (raw) for (const [k, v] of JSON.parse(raw) as [string, T][]) this.map.set(k, v);
    } catch { /* corrupt or unavailable: start empty */ }
  }

  get size() { return this.map.size; }

  get(projectId: string, path: string): T | undefined {
    const k = keyOf(projectId, path), v = this.map.get(k);
    if (v === undefined) return undefined;
    this.map.delete(k); this.map.set(k, v); // most recently used last
    return v;
  }

  peek(projectId: string, path: string): T | undefined { return this.map.get(keyOf(projectId, path)); }

  set(projectId: string, path: string, value: T) {
    const k = keyOf(projectId, path);
    this.map.delete(k);
    this.map.set(k, value);
    while (this.map.size > this.opts.max) this.map.delete(this.map.keys().next().value!);
    this.schedule();
  }

  delete(projectId: string, path: string) { if (this.map.delete(keyOf(projectId, path))) this.schedule(); }

  /** Entries of one project (path -> value), oldest first. */
  entries(projectId: string): [string, T][] {
    const prefix = projectId + SEP;
    return [...this.map].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k.slice(prefix.length), v]);
  }

  /** A file or folder was renamed: its entries move with it. */
  rename(projectId: string, from: string, to: string) {
    let changed = false;
    for (const [p, v] of this.entries(projectId)) {
      if (!under(p, from)) continue;
      this.map.delete(keyOf(projectId, p));
      this.map.set(keyOf(projectId, to + p.slice(from.length)), v);
      changed = true;
    }
    if (changed) this.schedule();
  }

  /** A file or folder was deleted: its entries go. */
  removeUnder(projectId: string, path: string) {
    let changed = false;
    for (const [p] of this.entries(projectId)) if (under(p, path)) { this.map.delete(keyOf(projectId, p)); changed = true; }
    if (changed) this.schedule();
  }

  /** Drop entries for paths that no longer exist. */
  prune(projectId: string, exists: (path: string) => boolean) {
    let changed = false;
    for (const [p] of this.entries(projectId)) if (!exists(p)) { this.map.delete(keyOf(projectId, p)); changed = true; }
    if (changed) this.schedule();
  }

  flush() {
    clearTimeout(this.timer); this.timer = undefined;
    try { if (this.opts.storage && this.opts.storageKey) this.opts.storage.setItem(this.opts.storageKey, JSON.stringify([...this.map])); } catch { /* quota or private mode */ }
  }

  private schedule() {
    if (!this.opts.storage || this.timer) return;
    this.timer = setTimeout(() => this.flush(), this.opts.flushMs ?? 400);
  }
}

export const sessionStorageOrNull = (): Storageish | null => { try { return typeof sessionStorage === "undefined" ? null : sessionStorage; } catch { return null; } };
