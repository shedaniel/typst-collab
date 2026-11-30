/**
 * Agent change log: what an agent actually did, recorded at the moment of each agent write (diff of the project state right
 * before vs. right after that single synchronous operation, so concurrent human edits can never be attributed to the agent).
 * Table `agent_changes`; rows live as long as their session's baseline version (`kind: "agent"`) exists.
 */
import { actorKey } from "./activity";
import type { Database } from "bun:sqlite";
import type { AgentChange, AgentHunk, AgentSessionSummary, AssetMeta, ClientIdentity } from "@typst-collab/shared";
import { lcsPairs } from "./diff";
import { log } from "./log";
import type { Snapshot } from "./versions";

export const MAX_CHANGES_PER_SESSION = 5000;
export const MAX_CHANGE_CONTENT = 1024 * 1024;
const CONTEXT_LINES = 2;

/** Line-level hunks turning `a` into `b` (Myers over lines; adjacent changes merge into one hunk). */
export function lineHunks(a: string, b: string): AgentHunk[] {
  if (a === b) return [];
  const la = a.split("\n"), lb = b.split("\n");
  let p = 0;
  while (p < la.length && p < lb.length && la[p] === lb[p]) p++;
  let s = 0;
  while (s < la.length - p && s < lb.length - p && la[la.length - 1 - s] === lb[lb.length - 1 - s]) s++;
  const ma = la.slice(p, la.length - s), mb = lb.slice(p, lb.length - s);
  const ids = new Map<string, number>();
  const id = (l: string) => ids.get(l) ?? (ids.set(l, ids.size), ids.size - 1);
  const pairs = ma.length && mb.length ? lcsPairs(ma.map(id), mb.map(id), 2000) ?? [] : [];
  const out: AgentHunk[] = [];
  const hunk = (ai: number, aj: number, bi: number, bj: number) => {
    if (ai === aj && bi === bj) return;
    const a0 = p + ai, a1 = p + aj, b0 = p + bi, b1 = p + bj;
    out.push({
      oldStart: a0 + 1, oldText: la.slice(a0, a1).join("\n"), oldLines: a1 - a0,
      newStart: b0 + 1, newText: lb.slice(b0, b1).join("\n"), newLines: b1 - b0,
      beforeContext: lb.slice(Math.max(0, b0 - CONTEXT_LINES), b0),
      afterContext: lb.slice(b1, b1 + CONTEXT_LINES),
    });
  };
  let ai = 0, bi = 0;
  for (const [x, y] of pairs) { hunk(ai, x, bi, y); ai = x + 1; bi = y + 1; }
  hunk(ai, ma.length, bi, mb.length);
  return out;
}

/** Stored per change (superset of the public AgentChange fields). */
interface ChangeData {
  hunks?: AgentHunk[]; content?: string; truncated?: boolean;
  assetHash?: string; size?: number; previousAssetHash?: string; mime?: string;
  asset?: AssetMeta; previousAsset?: AssetMeta;
}
export interface ChangeDraft { kind: AgentChange["kind"]; path: string; fromPath?: string; data: ChangeData; added: number; removed: number }

const lineCount = (t: string) => (t === "" ? 0 : t.split("\n").length);
const capped = (t: string): Pick<ChangeData, "content" | "truncated"> => (Buffer.byteLength(t) > MAX_CHANGE_CONTENT ? { truncated: true } : { content: t });

/** Changes between two project snapshots taken around ONE agent operation. Moves are detected as delete+create of identical content. */
export function diffSnapshots(before: Snapshot, after: Snapshot): ChangeDraft[] {
  const out: ChangeDraft[] = [];
  const created = Object.keys(after.files).filter((p) => !(p in before.files));
  const deleted = Object.keys(before.files).filter((p) => !(p in after.files));
  const usedCreated = new Set<string>();
  const movedFrom = new Set<string>();
  const base = (p: string) => p.slice(p.lastIndexOf("/") + 1);
  for (const d of deleted) {
    const same = created.filter((c) => !usedCreated.has(c) && after.files[c] === before.files[d]);
    const c = same.find((x) => base(x) === base(d)) ?? same[0];
    if (c === undefined) continue;
    usedCreated.add(c);
    movedFrom.add(d);
    out.push({ kind: "move", path: c, fromPath: d, data: {}, added: 0, removed: 0 });
  }
  for (const [p, text] of Object.entries(after.files)) {
    const old = before.files[p];
    if (old === undefined) {
      if (!usedCreated.has(p)) out.push({ kind: "create", path: p, data: capped(text), added: lineCount(text), removed: 0 });
    } else if (old !== text) {
      const hunks = lineHunks(old, text);
      if (hunks.length) out.push({ kind: "edit", path: p, data: { hunks }, added: hunks.reduce((n, h) => n + (h.newLines ?? 0), 0), removed: hunks.reduce((n, h) => n + (h.oldLines ?? 0), 0) });
    }
  }
  for (const d of deleted) if (!movedFrom.has(d)) out.push({ kind: "delete", path: d, data: capped(before.files[d]!), added: 0, removed: lineCount(before.files[d]!) });

  const aCreated = Object.keys(after.assets).filter((p) => !(p in before.assets));
  const aDeleted = Object.keys(before.assets).filter((p) => !(p in after.assets));
  const aUsed = new Set<string>(), aMoved = new Set<string>();
  for (const d of aDeleted) {
    const c = aCreated.find((x) => !aUsed.has(x) && after.assets[x]!.hash === before.assets[d]!.hash);
    if (c === undefined) continue;
    aUsed.add(c); aMoved.add(d);
    out.push({ kind: "move", path: c, fromPath: d, data: { assetHash: after.assets[c]!.hash, size: after.assets[c]!.size, mime: after.assets[c]!.mime, asset: after.assets[c] }, added: 0, removed: 0 });
  }
  for (const [p, m] of Object.entries(after.assets)) {
    const old = before.assets[p];
    if (aUsed.has(p) || (old && old.hash === m.hash && old.mime === m.mime)) continue;
    out.push({
      kind: "asset-put", path: p, added: 0, removed: 0,
      data: { assetHash: m.hash, size: m.size, mime: m.mime, asset: m, ...(old ? { previousAssetHash: old.hash, previousAsset: old } : {}) },
    });
  }
  for (const d of aDeleted) {
    if (aMoved.has(d)) continue;
    const m = before.assets[d]!;
    out.push({ kind: "asset-delete", path: d, data: { assetHash: m.hash, size: m.size, mime: m.mime, asset: m }, added: 0, removed: 0 });
  }
  return out;
}

interface Row {
  id: number; project_id: string; session_id: string; at: number; actor: string; kind: AgentChange["kind"]; path: string; from_path: string | null;
  data: string; added: number; removed: number;
}

export interface StoredChange extends AgentChange { added: number; removed: number; internal: ChangeData }

function toChange(r: Row): StoredChange {
  const d = JSON.parse(r.data) as ChangeData;
  const { asset: _a, previousAsset: _p, ...pub } = d;
  return {
    id: r.id, sessionId: r.session_id, at: r.at, actor: JSON.parse(r.actor) as ClientIdentity, kind: r.kind, path: r.path,
    ...(r.from_path !== null ? { fromPath: r.from_path } : {}), ...pub, added: r.added, removed: r.removed, internal: d,
  };
}
export const publicChange = ({ added: _a, removed: _r, internal: _i, ...c }: StoredChange): AgentChange => c;

export class AgentChangesRepo {
  private q;
  constructor(private db: Database) {
    this.q = {
      insert: db.query("INSERT INTO agent_changes (project_id, session_id, at, actor, actor_key, kind, path, from_path, data, added, removed, hashes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"),
      list: db.query<Row, [string, string, number]>("SELECT * FROM agent_changes WHERE project_id = ? AND session_id = ? AND id > ? ORDER BY id"),
      count: db.query<{ n: number }, [string, string]>("SELECT COUNT(*) AS n FROM agent_changes WHERE project_id = ? AND session_id = ?"),
      trim: db.query("DELETE FROM agent_changes WHERE id IN (SELECT id FROM agent_changes WHERE project_id = ?1 AND session_id = ?2 ORDER BY id LIMIT ?3)"),
      remove: db.query("DELETE FROM agent_changes WHERE project_id = ? AND id = ?"),
      update: db.query("UPDATE agent_changes SET data = ?, added = ?, removed = ? WHERE project_id = ? AND id = ?"),
      hashes: db.query<{ hashes: string }, [string]>("SELECT hashes FROM agent_changes WHERE project_id = ? AND hashes IS NOT NULL"),
      orphans: db.query("DELETE FROM agent_changes WHERE project_id = ?1 AND session_id NOT IN (SELECT id FROM versions WHERE project_id = ?1 AND kind = 'agent')"),
      orphansAll: db.query("DELETE FROM agent_changes WHERE session_id NOT IN (SELECT id FROM versions WHERE kind = 'agent')"),
    };
  }

  insert(projectId: string, sessionId: string, actor: ClientIdentity, at: number, drafts: ChangeDraft[]): StoredChange[] {
    const out: StoredChange[] = [];
    this.db.transaction(() => {
      for (const d of drafts) {
        const hashes = [d.data.assetHash, d.data.previousAssetHash].filter(Boolean);
        const r = this.q.insert.run(projectId, sessionId, at, JSON.stringify(actor), actorKey(actor), d.kind, d.path, d.fromPath ?? null,
          JSON.stringify(d.data), d.added, d.removed, hashes.length ? JSON.stringify(hashes) : null);
        out.push(toChange({ id: Number(r.lastInsertRowid), project_id: projectId, session_id: sessionId, at, actor: JSON.stringify(actor), kind: d.kind, path: d.path, from_path: d.fromPath ?? null, data: JSON.stringify(d.data), added: d.added, removed: d.removed }));
      }
      const n = this.q.count.get(projectId, sessionId)!.n;
      if (n > MAX_CHANGES_PER_SESSION) this.q.trim.run(projectId, sessionId, n - MAX_CHANGES_PER_SESSION);
    })();
    return out;
  }

  list(projectId: string, sessionId: string, after = 0): StoredChange[] {
    return this.q.list.all(projectId, sessionId, after).map(toChange);
  }

  remove(projectId: string, id: number) { this.q.remove.run(projectId, id); }

  /** Keep only some hunks of an edit (the rest was undone). */
  updateHunks(projectId: string, c: StoredChange, hunks: AgentHunk[]) {
    const data = { ...c.internal, hunks };
    this.q.update.run(JSON.stringify(data), hunks.reduce((n, h) => n + (h.newLines ?? 0), 0), hunks.reduce((n, h) => n + (h.oldLines ?? 0), 0), projectId, c.id);
  }

  /** Blob hashes referenced by recorded agent changes (kept alive by blob GC while the session exists). */
  referencedHashes(projectId: string): Set<string> {
    const out = new Set<string>();
    for (const r of this.q.hashes.all(projectId)) for (const h of JSON.parse(r.hashes) as string[]) out.add(h);
    return out;
  }

  /** Drop rows whose session baseline version is gone (thinned / deleted). */
  prune(projectId?: string) {
    try { if (projectId) this.q.orphans.run(projectId); else this.q.orphansAll.run(); } catch (e) { log.warn("agent change prune failed", { error: e }); }
  }

  summarize(session: { id: string; createdAt: number; author?: ClientIdentity | null }, changes: StoredChange[]): AgentSessionSummary {
    const files = new Map<string, AgentSessionSummary["files"][number]>();
    for (const c of changes) {
      const isAsset = c.kind.startsWith("asset") || (c.kind === "move" && c.assetHash !== undefined);
      let f = files.get(c.fromPath ?? c.path);
      if (c.kind === "move" && c.fromPath) {
        files.delete(c.fromPath);
        f = f ? { ...f, path: c.path, kind: f.kind === "create" ? "create" : isAsset ? "asset" : "move" } : { path: c.path, kind: isAsset ? "asset" : "move", added: 0, removed: 0 };
        files.set(c.path, f);
        continue;
      }
      if (!f) { f = { path: c.path, kind: "edit", added: 0, removed: 0 }; files.set(c.path, f); }
      if (isAsset) f.kind = "asset";
      else if (c.kind === "create") f.kind = f.kind === "delete" ? "edit" : "create";
      else if (c.kind === "delete") { if (f.kind === "create") { files.delete(c.path); continue; } f.kind = "delete"; }
      f.added += c.added;
      f.removed += c.removed;
    }
    return {
      sessionId: session.id, baselineVersionId: session.id, actor: session.author ?? changes[0]?.actor ?? { name: "agent", icon: "robot", color: "#888888", kind: "agent" },
      startedAt: session.createdAt, lastChangeAt: changes.length ? changes[changes.length - 1]!.at : null, changeCount: changes.length,
      files: [...files.values()].sort((a, b) => a.path.localeCompare(b.path)),
    };
  }
}
