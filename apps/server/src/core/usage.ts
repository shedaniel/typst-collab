import type { Database } from "bun:sqlite";
import * as Y from "yjs";
import { getAssets, getFiles } from "@typst-collab/shared";
import type { DocManager, LoadedDoc } from "./docs";
import { log } from "./log";
import type { VersionsRepo } from "./versions";

export interface ProjectUsage {
  projectId: string;
  /** Unique blobs referenced by the live document (counted once per hash). */
  assetBytes: number;
  /** UTF-8 bytes of all text files. */
  textBytes: number;
  /** Stored version snapshots plus blobs only versions still reference. */
  versionBytes: number;
  totalBytes: number;
  /** Text files + assets (folders and @preview packages do not count). */
  fileCount: number;
  updatedAt: number;
}

interface Row { project_id: string; asset_bytes: number; text_bytes: number; version_bytes: number; updated_at: number; file_count: number }
const toUsage = (r: Row): ProjectUsage => ({
  projectId: r.project_id, assetBytes: r.asset_bytes, textBytes: r.text_bytes, versionBytes: r.version_bytes,
  totalBytes: r.asset_bytes + r.text_bytes + r.version_bytes, fileCount: r.file_count, updatedAt: r.updated_at,
});

/** Above this many characters the text byte count of a document is recomputed at most every TEXT_THROTTLE_MS. */
const TEXT_THROTTLE_CHARS = 256 * 1024;
const TEXT_THROTTLE_MS = 10_000;

/**
 * `project_usage` accounting. Everything that changes a project goes through its Y.Doc (REST, MCP, import, clone, restore, agent writes,
 * websocket edits), so the doc-derived part (assets once per unique hash, text bytes) is refreshed whenever the doc's metadata is mirrored
 * to SQL (`DocManager.onMeta`: debounced 1 s, on eviction, on shutdown). Versions change through `VersionsRepo.onChange`. An hourly slice-wise
 * recompute (and one at startup, and on admin request) repairs drift and fills rows of projects nobody touched since the table existed.
 */
export class UsageTracker {
  private versionAssets = new Map<string, Map<string, number>>();
  private textCache = new WeakMap<LoadedDoc, { at: number; bytes: number }>();
  private timers: ReturnType<typeof setTimeout>[] = [];
  private stopped = false;
  private queue: string[] = [];
  private running = false;

  constructor(private db: Database, private docs: DocManager, private versions: VersionsRepo, private now: () => number = Date.now) {
    versions.onChange = (projectId, added) => this.versionsChanged(projectId, added);
  }

  get(projectId: string): ProjectUsage | null {
    const r = this.db.query<Row, [string]>("SELECT u.project_id, u.asset_bytes, u.text_bytes, u.version_bytes, u.updated_at, p.file_count FROM project_usage u JOIN projects p ON p.id = u.project_id WHERE u.project_id = ?").get(projectId);
    return r ? toUsage(r) : null;
  }

  /** Usage of a project, computing it first when no row exists yet. */
  ensure(projectId: string): ProjectUsage {
    this.docs.flushMeta();
    return this.get(projectId) ?? this.recompute(projectId);
  }

  private fromDoc(l: LoadedDoc) {
    const live = new Map<string, number>();
    for (const m of getAssets(l.doc).values()) live.set(m.hash, m.size);
    let assetBytes = 0;
    for (const n of live.values()) assetBytes += n;
    let chars = 0;
    for (const t of getFiles(l.doc).values()) if (t instanceof Y.Text) chars += t.length;
    const cached = this.textCache.get(l);
    let textBytes: number;
    if (cached && chars > TEXT_THROTTLE_CHARS && this.now() - cached.at < TEXT_THROTTLE_MS) textBytes = cached.bytes;
    else {
      textBytes = 0;
      for (const t of getFiles(l.doc).values()) if (t instanceof Y.Text) textBytes += Buffer.byteLength(t.toString());
      this.textCache.set(l, { at: this.now(), bytes: textBytes });
    }
    // blobs that only retained versions still reference occupy space too
    let retained = 0;
    for (const [hash, size] of this.versionAssetsOf(l.id)) if (!live.has(hash)) retained += size;
    return { assetBytes, textBytes, versionBytes: this.versions.dataBytes(l.id) + retained };
  }

  private versionAssetsOf(projectId: string): Map<string, number> {
    let m = this.versionAssets.get(projectId);
    if (!m) { m = this.versions.assetSizes(projectId); this.versionAssets.set(projectId, m); }
    return m;
  }

  /** Refresh the row of a loaded doc (cheap; called from the metadata mirror). */
  refresh(l: LoadedDoc) {
    try {
      const u = this.fromDoc(l);
      this.db.query("INSERT INTO project_usage (project_id, asset_bytes, text_bytes, version_bytes, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(project_id) DO UPDATE SET asset_bytes = excluded.asset_bytes, text_bytes = excluded.text_bytes, version_bytes = excluded.version_bytes, updated_at = excluded.updated_at")
        .run(l.id, u.assetBytes, u.textBytes, u.versionBytes, this.now());
    } catch (e) {
      log.warn("usage refresh failed", { project: l.id, error: e });
    }
  }

  /** What `versionBytes` consists of: the stored snapshots, and blobs only versions still reference (they free up when those versions are deleted). */
  versionBreakdown(projectId: string): { count: number; snapshotBytes: number; onlyInVersions: { blobs: number; bytes: number } } {
    const l = this.docs.acquire(projectId);
    try {
      const live = new Set<string>();
      for (const m of getAssets(l.doc).values()) live.add(m.hash);
      let blobs = 0, bytes = 0;
      for (const [hash, size] of this.versionAssetsOf(projectId)) if (!live.has(hash)) { blobs++; bytes += size; }
      const count = this.db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM versions WHERE project_id = ?").get(projectId)!.n;
      return { count, snapshotBytes: this.versions.dataBytes(projectId), onlyInVersions: { blobs, bytes } };
    } finally { this.docs.release(l); }
  }

  /** Versions were added/removed/thinned. */
  versionsChanged(projectId: string, added?: Map<string, number>) {
    const cached = this.versionAssets.get(projectId);
    if (added && cached) for (const [h, n] of added) cached.set(h, n); // a new version only adds hashes
    else this.versionAssets.delete(projectId);
    try { this.refreshProject(projectId); } catch (e) { log.debug("usage: versions changed for a vanished project", { project: projectId, error: e }); }
  }

  private refreshProject(projectId: string) {
    const l = this.docs.acquire(projectId);
    try { this.refresh(l); } finally { this.docs.release(l); }
  }

  /** Full recompute of one project (loads its document when needed). */
  recompute(projectId: string): ProjectUsage {
    this.versionAssets.delete(projectId);
    const l = this.docs.acquire(projectId);
    try {
      this.textCache.delete(l);
      this.docs.syncMeta(l); // file_count etc. first
      this.refresh(l);
    } finally {
      this.docs.release(l);
    }
    return this.get(projectId)!;
  }

  /** Sum over the projects `ownerId` owns. */
  ownerUsage(ownerId: string): { usedBytes: number; projects: number } {
    this.docs.flushMeta();
    const r = this.db.query<{ n: number; c: number }, [string]>(
      "SELECT COALESCE(SUM(u.asset_bytes + u.text_bytes + u.version_bytes), 0) AS n, COUNT(*) AS c FROM projects p LEFT JOIN project_usage u ON u.project_id = p.id WHERE p.owner_id = ?",
    ).get(ownerId)!;
    return { usedBytes: r.n, projects: r.c };
  }

  /** Per-project rows of an owner (largest first). */
  ownerProjects(ownerId: string): { id: string; name: string; bytes: number }[] {
    this.docs.flushMeta();
    return this.db.query<{ id: string; name: string; bytes: number }, [string]>(
      "SELECT p.id AS id, p.name AS name, COALESCE(u.asset_bytes + u.text_bytes + u.version_bytes, 0) AS bytes FROM projects p LEFT JOIN project_usage u ON u.project_id = p.id WHERE p.owner_id = ? ORDER BY bytes DESC, p.name",
    ).all(ownerId);
  }

  /** Make sure every project of the owner has a row (first request after the table was introduced). */
  ensureOwner(ownerId: string) {
    for (const r of this.db.query<{ id: string }, [string]>("SELECT p.id AS id FROM projects p LEFT JOIN project_usage u ON u.project_id = p.id WHERE p.owner_id = ? AND u.project_id IS NULL").all(ownerId)) {
      try { this.recompute(r.id); } catch { /* deleted meanwhile */ }
    }
  }

  // ---------------------------------------------------------------- background recompute (small slices, off the request path)

  /** Queue every project; they are processed one per tick. Returns the number queued. */
  scheduleAll(): number {
    const ids = this.db.query<{ id: string }, []>("SELECT id FROM projects").all().map((r) => r.id);
    for (const id of ids) if (!this.queue.includes(id)) this.queue.push(id);
    this.pump();
    return ids.length;
  }

  private pump() {
    if (this.running || this.stopped) return;
    this.running = true;
    const step = () => {
      if (this.stopped) { this.running = false; return; }
      const id = this.queue.shift();
      if (!id) { this.running = false; return; }
      try { this.recompute(id); } catch { /* project vanished */ }
      const t = setTimeout(step, 15);
      t.unref?.();
      this.timers.push(t);
      if (this.timers.length > 50) this.timers.splice(0, 25);
    };
    const t = setTimeout(step, 0);
    t.unref?.();
    this.timers.push(t);
  }

  /** Resolves when the queue is drained (tests / admin recompute). */
  async idle(): Promise<void> {
    while (this.running || this.queue.length) await new Promise((r) => setTimeout(r, 10));
  }

  /** Startup recompute and hourly repair. */
  startBackground(everyMs = 3_600_000): () => void {
    this.scheduleAll();
    const iv = setInterval(() => this.scheduleAll(), everyMs);
    iv.unref?.();
    return () => { this.stopped = true; clearInterval(iv); for (const t of this.timers) clearTimeout(t); };
  }

  stop() { this.stopped = true; for (const t of this.timers) clearTimeout(t); }
}
