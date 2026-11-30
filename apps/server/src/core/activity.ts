import type { Database } from "bun:sqlite";
import { customAlphabet } from "nanoid";
import type { ActivityEvent, ActivityKind, ClientIdentity } from "@typst-collab/shared";
import { log } from "./log";

const newId = customAlphabet("0123456789abcdefghijklmnopqrstuvwxyz", 14);

/** Edits by the same actor to the same file are merged while the gap between them stays below this. */
export const EDIT_BURST_GAP_MS = 5 * 60_000;
/** ...but one aggregated edit event never spans more than this (keeps the feed meaningful for all-day sessions). */
export const EDIT_BURST_MAX_MS = 60 * 60_000;
export const MAX_EVENTS_PER_PROJECT = 5000;
export const MAX_EVENT_AGE_MS = 90 * 24 * 3_600_000;
const FLUSH_MS = 1500;
/** Kinds that change project content (used to decide whether an agent session is still active). */
const CONTENT_KINDS: ActivityKind[] = ["edit", "create", "delete", "rename", "upload", "restore", "agent-session"];
const PRUNE_EVERY = 200;

interface Row {
  id: string; project_id: string; at: number; kind: ActivityKind; actor: string | null; path: string | null; detail: string | null; version_id: string | null;
}
const toEvent = (r: Row): ActivityEvent => ({
  id: r.id, projectId: r.project_id, at: r.at, kind: r.kind,
  actor: r.actor ? (JSON.parse(r.actor) as ClientIdentity) : null,
  ...(r.path !== null ? { path: r.path } : {}),
  ...(r.detail !== null ? { detail: r.detail } : {}),
  ...(r.version_id !== null ? { versionId: r.version_id } : {}),
});

/** Stable key of an actor for aggregation / agent-session lookup. */
/** Who an event belongs to: the stable author id when the server stamped one (accounts mode), else the name. */
export const actorKey = (a: ClientIdentity | null | undefined) => (a ? `${a.kind ?? "human"}:${a.authorId ?? a.name}` : "");

export const editDetail = (added: number, removed: number) => `+${added} −${removed} chars`;

interface Burst { event: ActivityEvent; startedAt: number; added: number; removed: number; dirty: boolean }

export type ActivityInput = Omit<ActivityEvent, "id" | "at" | "actor"> & { at?: number; actor?: ClientIdentity | null };

/**
 * `activity` table + live fan-out (SSE). Edits are aggregated in memory per (project, actor, file) and written through
 * (debounced) so a typing human produces one row that is updated in place.
 */
export class ActivityLog {
  private q;
  private listeners = new Map<string, Set<(e: ActivityEvent) => void>>();
  private bursts = new Map<string, Burst>();
  private inserts = new Map<string, number>();
  private flushTimer?: ReturnType<typeof setTimeout>;

  constructor(private db: Database) {
    this.q = {
      insert: db.query("INSERT INTO activity (id, project_id, at, kind, actor, actor_key, path, detail, version_id, added, removed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"),
      update: db.query("UPDATE activity SET at = ?, detail = ?, added = ?, removed = ? WHERE id = ?"),
      remove: db.query("DELETE FROM activity WHERE id = ?"),
      list: db.query<Row, [string, number, number]>("SELECT id, project_id, at, kind, actor, path, detail, version_id FROM activity WHERE project_id = ? AND at < ? ORDER BY at DESC, rowid DESC LIMIT ?"),
      lastByActor: db.query<{ at: number }, [string, string]>(
        `SELECT MAX(at) AS at FROM activity WHERE project_id = ? AND actor_key = ? AND kind IN (${CONTENT_KINDS.map((k) => `'${k}'`).join(", ")})`,
      ),
      lastEdit: db.query<{ id: string; at: number; added: number; removed: number; actor: string | null; path: string }, [string, string, string, number]>(
        "SELECT id, at, added, removed, actor, path FROM activity WHERE project_id = ? AND kind = 'edit' AND actor_key = ? AND path = ? AND at >= ? ORDER BY at DESC LIMIT 1",
      ),
      pruneCount: db.query("DELETE FROM activity WHERE project_id = ?1 AND rowid NOT IN (SELECT rowid FROM activity WHERE project_id = ?1 ORDER BY at DESC, rowid DESC LIMIT ?2)"),
      pruneAge: db.query("DELETE FROM activity WHERE at < ?"),
      deleteProject: db.query("DELETE FROM activity WHERE project_id = ?"),
    };
  }

  // ------------------------------------------------------------------ write

  /** Insert one event and broadcast it (unless `silent`; call `emit` later). */
  record(input: ActivityInput, opts: { silent?: boolean } = {}): ActivityEvent {
    const e: ActivityEvent = {
      id: newId(), projectId: input.projectId, at: input.at ?? Date.now(), kind: input.kind, actor: input.actor ?? null,
      ...(input.path !== undefined ? { path: input.path } : {}),
      ...(input.detail !== undefined ? { detail: input.detail.slice(0, 500) } : {}),
      ...(input.versionId !== undefined ? { versionId: input.versionId } : {}),
    };
    this.insertRow(e, 0, 0);
    if (!opts.silent) this.emit(e);
    return e;
  }

  /** Remove an event that was recorded silently for a write that then failed. */
  discard(id: string) {
    try { this.q.remove.run(id); } catch (err) { log.warn("activity discard failed", { error: err }); }
  }

  /** Count characters changed by `actor` in `path`; merged into the actor's current burst for that file. */
  noteEdit(projectId: string, actor: ClientIdentity | null, path: string, added: number, removed: number, now = Date.now()) {
    if (added === 0 && removed === 0) return;
    const key = `${projectId}\0${actorKey(actor)}\0${path}`;
    let b = this.bursts.get(key);
    if (b && (now - b.event.at >= EDIT_BURST_GAP_MS || now - b.startedAt >= EDIT_BURST_MAX_MS)) {
      this.flushBurst(b);
      this.bursts.delete(key);
      b = undefined;
    }
    if (!b) {
      // Resume a burst persisted before a restart / doc eviction.
      const r = this.q.lastEdit.get(projectId, actorKey(actor), path, now - EDIT_BURST_GAP_MS);
      if (r) {
        b = { event: { id: r.id, projectId, at: r.at, kind: "edit", actor, path, detail: editDetail(r.added, r.removed) }, startedAt: r.at, added: r.added, removed: r.removed, dirty: false };
      } else {
        const event: ActivityEvent = { id: newId(), projectId, at: now, kind: "edit", actor, path, detail: editDetail(added, removed) };
        this.insertRow(event, added, removed);
        this.emit(event);
        this.bursts.set(key, { event, startedAt: now, added, removed, dirty: false });
        return;
      }
      this.bursts.set(key, b);
    }
    b.added += added;
    b.removed += removed;
    b.event = { ...b.event, at: now, detail: editDetail(b.added, b.removed), actor: actor ?? b.event.actor };
    b.dirty = true;
    this.flushTimer ??= setTimeout(() => this.flush(), FLUSH_MS);
    this.flushTimer.unref?.();
  }

  /** Write pending burst updates to SQL and broadcast them. */
  flush() {
    clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    const now = Date.now();
    for (const [key, b] of this.bursts) {
      this.flushBurst(b);
      if (now - b.event.at >= EDIT_BURST_GAP_MS) this.bursts.delete(key);
    }
  }

  private flushBurst(b: Burst) {
    if (!b.dirty) return;
    b.dirty = false;
    try { this.q.update.run(b.event.at, b.event.detail ?? null, b.added, b.removed, b.event.id); } catch (err) { log.warn("activity update failed", { error: err }); }
    this.emit(b.event);
  }

  private insertRow(e: ActivityEvent, added: number, removed: number) {
    try {
      this.q.insert.run(e.id, e.projectId, e.at, e.kind, e.actor ? JSON.stringify(e.actor) : null, actorKey(e.actor), e.path ?? null, e.detail ?? null, e.versionId ?? null, added, removed);
    } catch (err) {
      log.warn("activity insert failed", { project: e.projectId, error: err });
      return;
    }
    const n = (this.inserts.get(e.projectId) ?? 0) + 1;
    this.inserts.set(e.projectId, n);
    if (n % PRUNE_EVERY === 0) this.prune(e.projectId);
  }

  /** Keep at most MAX_EVENTS_PER_PROJECT rows for `projectId` and drop rows older than 90 days (all projects). */
  prune(projectId?: string, now = Date.now(), max = MAX_EVENTS_PER_PROJECT) {
    try {
      if (projectId) this.q.pruneCount.run(projectId, max);
      this.q.pruneAge.run(now - MAX_EVENT_AGE_MS);
    } catch (err) {
      log.warn("activity prune failed", { error: err });
    }
  }

  deleteProject(projectId: string) {
    for (const k of [...this.bursts.keys()]) if (k.startsWith(`${projectId}\0`)) this.bursts.delete(k);
    this.inserts.delete(projectId);
    this.q.deleteProject.run(projectId);
  }

  // ------------------------------------------------------------------- read

  list(projectId: string, opts: { limit?: number; before?: number } = {}): ActivityEvent[] {
    this.flush();
    const limit = Math.min(Math.max(Math.floor(opts.limit ?? 50), 1), 500);
    return this.q.list.all(projectId, opts.before ?? Number.MAX_SAFE_INTEGER, limit).map(toEvent);
  }

  /** Time of the latest content-changing event (edit, create, ..., not comments/versions) attributed to `actor` in the project (0 if none). */
  lastAt(projectId: string, actor: ClientIdentity): number {
    let at = this.q.lastByActor.get(projectId, actorKey(actor))?.at ?? 0;
    for (const [k, b] of this.bursts) if (k.startsWith(`${projectId}\0${actorKey(actor)}\0`)) at = Math.max(at, b.event.at);
    return at;
  }

  // ------------------------------------------------------------------- live

  subscribe(projectId: string, fn: (e: ActivityEvent) => void): () => void {
    let set = this.listeners.get(projectId);
    if (!set) this.listeners.set(projectId, (set = new Set()));
    set.add(fn);
    return () => {
      set!.delete(fn);
      if (set!.size === 0 && this.listeners.get(projectId) === set) this.listeners.delete(projectId);
    };
  }

  emit(e: ActivityEvent) {
    for (const fn of this.listeners.get(e.projectId) ?? []) {
      try { fn(e); } catch (err) { log.warn("activity listener failed", { error: err }); }
    }
  }

  close() { this.flush(); }
}
