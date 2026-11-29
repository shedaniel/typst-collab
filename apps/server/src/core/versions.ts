import type { Database } from "bun:sqlite";
import { customAlphabet } from "nanoid";
import type { AssetMeta, ClientIdentity, Version, VersionKind, VersionSummary } from "@typst-collab/shared";

/** Full content of a project at a point in time (assets are referenced by hash, blobs stay in S3). */
export interface Snapshot { files: Record<string, string>; assets: Record<string, AssetMeta>; mainFile: string }

const newId = customAlphabet("0123456789abcdefghijklmnopqrstuvwxyz", 12);
const HOUR = 3_600_000, DAY = 24 * HOUR;

interface Row {
  id: string; project_id: string; created_at: number; label: string | null; kind: VersionKind; author: string | null;
  file_count: number; asset_count: number; text_bytes: number; content_hash: string;
}
const toSummary = (r: Row): VersionSummary => ({
  id: r.id, projectId: r.project_id, createdAt: r.created_at, label: r.label, kind: r.kind,
  fileCount: r.file_count, assetCount: r.asset_count, textBytes: r.text_bytes,
  author: r.author ? (JSON.parse(r.author) as ClientIdentity) : null,
});
const COLS = "id, project_id, created_at, label, kind, author, file_count, asset_count, text_bytes, content_hash";

const sortedObject = <T>(o: Record<string, T>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
/** Stable fingerprint of a snapshot (ignores asset `updatedAt` so re-uploading identical bytes is not a change). */
export function snapshotHash(s: Snapshot): string {
  const assets = Object.fromEntries(Object.entries(s.assets).map(([p, a]) => [p, `${a.hash}:${a.mime}`]));
  return new Bun.CryptoHasher("sha1").update(JSON.stringify([sortedObject(s.files), sortedObject(assets), s.mainFile])).digest("hex");
}

/** `versions` table: gzip'd JSON snapshots, auto-snapshot thinning. */
export class VersionsRepo {
  /** Called after versions of a project were added or removed (usage accounting). */
  onChange?: (projectId: string, added?: Map<string, number>) => void;
  constructor(private db: Database) {}

  /** Bytes the stored (gzipped) snapshots of a project occupy in SQLite. */
  dataBytes(projectId: string): number {
    return this.db.query<{ n: number }, [string]>("SELECT COALESCE(SUM(length(data)), 0) AS n FROM versions WHERE project_id = ?").get(projectId)!.n;
  }

  /** hash -> size of every asset any stored version still references (those blobs stay in S3 for as long as the version exists). */
  assetSizes(projectId: string): Map<string, number> {
    const out = new Map<string, number>();
    for (const r of this.db.query<{ data: Uint8Array }, [string]>("SELECT data FROM versions WHERE project_id = ?").all(projectId)) {
      const snap = JSON.parse(new TextDecoder().decode(Bun.gunzipSync(r.data as Uint8Array<ArrayBuffer>))) as Snapshot;
      for (const a of Object.values(snap.assets)) out.set(a.hash, a.size);
    }
    return out;
  }

  insert(projectId: string, input: { kind: VersionKind; label?: string | null; author?: ClientIdentity | null; snapshot: Snapshot }, now = Date.now()): VersionSummary {
    const s = input.snapshot;
    const row: Row = {
      id: newId(), project_id: projectId, created_at: now, label: input.label?.trim() || null, kind: input.kind,
      author: input.author ? JSON.stringify(input.author) : null,
      file_count: Object.keys(s.files).length, asset_count: Object.keys(s.assets).length,
      text_bytes: Object.values(s.files).reduce((n, t) => n + Buffer.byteLength(t), 0), content_hash: snapshotHash(s),
    };
    const data = Bun.gzipSync(JSON.stringify(s));
    const hashes = JSON.stringify([...new Set(Object.values(s.assets).map((a) => a.hash))]);
    this.db.query(`INSERT INTO versions (${COLS}, asset_hashes, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      row.id, row.project_id, row.created_at, row.label, row.kind, row.author, row.file_count, row.asset_count, row.text_bytes, row.content_hash, hashes, data,
    );
    this.onChange?.(projectId, new Map(Object.values(s.assets).map((a) => [a.hash, a.size])));
    return toSummary(row);
  }

  list(projectId: string): VersionSummary[] {
    return this.db.query<Row, [string]>(`SELECT ${COLS} FROM versions WHERE project_id = ? ORDER BY created_at DESC, rowid DESC`).all(projectId).map(toSummary);
  }

  get(projectId: string, id: string): Version | null {
    const r = this.db.query<Row & { data: Uint8Array }, [string, string]>(`SELECT ${COLS}, data FROM versions WHERE project_id = ? AND id = ?`).get(projectId, id);
    if (!r) return null;
    const snap = JSON.parse(new TextDecoder().decode(Bun.gunzipSync(r.data as Uint8Array<ArrayBuffer>))) as Snapshot;
    return { ...toSummary(r), ...snap };
  }

  latest(projectId: string): { createdAt: number; contentHash: string } | null {
    const r = this.db.query<{ created_at: number; content_hash: string }, [string]>(
      "SELECT created_at, content_hash FROM versions WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
    ).get(projectId);
    return r ? { createdAt: r.created_at, contentHash: r.content_hash } : null;
  }

  /** Latest agent-session baseline of `agentName` in the project (session id), if any. */
  latestAgentBaseline(projectId: string, agentName: string): string | null {
    const r = this.db.query<{ id: string }, [string, string]>(
      "SELECT id FROM versions WHERE project_id = ? AND kind = 'agent' AND COALESCE(json_extract(author, '$.authorId'), json_extract(author, '$.name')) = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
    ).get(projectId, agentName);
    return r?.id ?? null;
  }

  /** Asset hashes referenced by any stored version (kept alive during blob GC). */
  referencedHashes(projectId: string): Set<string> {
    const out = new Set<string>();
    for (const r of this.db.query<{ asset_hashes: string }, [string]>("SELECT asset_hashes FROM versions WHERE project_id = ?").all(projectId)) {
      for (const h of JSON.parse(r.asset_hashes) as string[]) out.add(h);
    }
    return out;
  }

  remove(projectId: string, id: string) {
    this.db.query("DELETE FROM versions WHERE project_id = ? AND id = ?").run(projectId, id);
    this.onChange?.(projectId);
  }

  removeMany(projectId: string, ids: string[]) {
    const del = this.db.query("DELETE FROM versions WHERE project_id = ? AND id = ?");
    this.db.transaction(() => { for (const id of ids) del.run(projectId, id); })();
    this.onChange?.(projectId);
  }

  /**
   * Bound history growth: auto snapshots are kept densely for 24h, hourly for 7 days, daily after that (max 200 total).
   * Agent-session baselines are always kept for 7 days and then thinned like old auto snapshots (one per day).
   * Manual / pre-restore / import versions are never thinned. Returns the number removed.
   */
  thin(projectId: string, now = Date.now()): number {
    const autos = this.db.query<{ id: string; created_at: number; kind: VersionKind }, [string]>(
      "SELECT id, created_at, kind FROM versions WHERE project_id = ? AND kind IN ('auto', 'agent') ORDER BY created_at DESC, rowid DESC",
    ).all(projectId);
    const seen = new Set<string>();
    const drop: string[] = [];
    let kept = 0;
    for (const v of autos) {
      const age = now - v.created_at;
      if (v.kind === "agent" && age < 7 * DAY) continue;
      const bucket = age < DAY ? `n${v.id}` : age < 7 * DAY ? `h${Math.floor(v.created_at / HOUR)}` : `d${Math.floor(v.created_at / DAY)}`;
      if (seen.has(bucket) || kept >= 200) drop.push(v.id);
      else { seen.add(bucket); kept++; }
    }
    const del = this.db.query("DELETE FROM versions WHERE id = ?");
    this.db.transaction(() => { for (const id of drop) del.run(id); })();
    if (drop.length) this.onChange?.(projectId);
    return drop.length;
  }
}
