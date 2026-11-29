import * as Y from "yjs";
import {
  captureThreadRanges, getAssets, getFiles, guessMime, retargetThreads, revertHunk, type AgentChange, type AgentHunk, type AssetMeta,
} from "@typst-collab/shared";
import { minimalEdit, type FileGroup } from "./model";

export const REVERT_ORIGIN = "review-revert";

export type SkipReason = "changed" | "ambiguous" | "already-reverted" | "edited-since" | "path-taken" | "too-large" | "gone";
export interface RevertReport {
  applied: number;
  skipped: { path: string; reason: SkipReason }[];
  /** Files the agent created that people have changed since: kept unless the caller confirms deleting them. */
  keptCreated: string[];
}
const report = (): RevertReport => ({ applied: 0, skipped: [], keptCreated: [] });

/** Replace only the differing region, so text around it keeps its Yjs identity (authorship, comment anchors, cursors). */
function setText(ytext: Y.Text, next: string) {
  const e = minimalEdit(ytext.toString(), next);
  if (!e) return;
  if (e.to > e.from) ytext.delete(e.from, e.to - e.from);
  if (e.insert) ytext.insert(e.from, e.insert);
}

function applyHunk(doc: Y.Doc, path: string, hunk: AgentHunk, out: RevertReport) {
  const ytext = getFiles(doc).get(path);
  if (!ytext) { out.skipped.push({ path, reason: "gone" }); return; }
  const r = revertHunk(ytext.toString(), hunk);
  if (!r.ok) { if (r.reason !== "already-reverted") out.skipped.push({ path, reason: r.reason }); return; }
  setText(ytext, r.text);
  out.applied++;
}

/** Revert a single hunk (one transaction, undoable through the review undo manager). */
export function revertOne(doc: Y.Doc, path: string, hunk: AgentHunk): RevertReport {
  const out = report();
  doc.transact(() => applyHunk(doc, path, hunk, out), REVERT_ORIGIN);
  return out;
}

function moveText(doc: Y.Doc, from: string, to: string) {
  const files = getFiles(doc);
  const content = files.get(from)!.toString();
  const ranges = captureThreadRanges(doc, [from]);
  files.delete(from);
  files.set(to, new Y.Text(content));
  retargetThreads(doc, new Map([[from, to]]), ranges);
}

function undoChange(doc: Y.Doc, c: AgentChange, out: RevertReport, opts: { deleteCreated: boolean; baselineAssets?: Record<string, AssetMeta> }) {
  const files = getFiles(doc), assets = getAssets(doc);
  switch (c.kind) {
    case "edit":
      for (const h of [...(c.hunks ?? [])].reverse()) applyHunk(doc, c.path, h, out);
      return;
    case "move": {
      const from = c.fromPath;
      if (!from) return;
      const isAsset = assets.has(c.path);
      if (!files.has(c.path) && !isAsset) { out.skipped.push({ path: c.path, reason: "gone" }); return; }
      if (files.has(from) || assets.has(from)) { out.skipped.push({ path: from, reason: "path-taken" }); return; }
      if (isAsset) { const m = assets.get(c.path)!; assets.delete(c.path); assets.set(from, { ...m }); } else moveText(doc, c.path, from);
      out.applied++;
      return;
    }
    case "create": {
      const t = files.get(c.path);
      if (!t) return;
      if (c.content !== undefined && !c.truncated && t.toString() === c.content) { files.delete(c.path); out.applied++; }
      else if (opts.deleteCreated) { files.delete(c.path); out.applied++; }
      else out.keptCreated.push(c.path);
      return;
    }
    case "delete":
      if (files.has(c.path)) { out.skipped.push({ path: c.path, reason: "path-taken" }); return; }
      if (c.content === undefined || c.truncated) { out.skipped.push({ path: c.path, reason: "too-large" }); return; }
      files.set(c.path, new Y.Text(c.content));
      out.applied++;
      return;
    case "asset-put": {
      const cur = assets.get(c.path);
      if (!cur) return;
      if (cur.hash !== c.assetHash) { out.skipped.push({ path: c.path, reason: "edited-since" }); return; }
      if (c.previousAssetHash) {
        const base = opts.baselineAssets?.[c.path];
        assets.set(c.path, { hash: c.previousAssetHash, size: base?.hash === c.previousAssetHash ? base.size : cur.size, mime: base?.mime ?? c.mime ?? cur.mime, updatedAt: Date.now() });
      } else assets.delete(c.path);
      out.applied++;
      return;
    }
    case "asset-delete":
      if (assets.has(c.path)) { out.skipped.push({ path: c.path, reason: "path-taken" }); return; }
      if (!c.assetHash) { out.skipped.push({ path: c.path, reason: "gone" }); return; }
      assets.set(c.path, { hash: c.assetHash, size: c.size ?? 0, mime: c.mime ?? guessMime(c.path), updatedAt: Date.now() });
      out.applied++;
      return;
  }
}

/**
 * Undo everything the agent did to one file, newest operation first, in ONE transaction (origin "review-revert"). Edits made by
 * people are never touched: hunks are located by their exact agent text and skipped when it is no longer there.
 */
export function revertGroup(doc: Y.Doc, g: FileGroup, opts: { deleteCreated?: boolean; baselineAssets?: Record<string, AssetMeta> } = {}): RevertReport {
  const out = report();
  doc.transact(() => {
    for (const c of [...g.changes].reverse()) undoChange(doc, c, out, { deleteCreated: !!opts.deleteCreated, baselineAssets: opts.baselineAssets });
  }, REVERT_ORIGIN);
  return out;
}

export const mergeReports = (list: RevertReport[]): RevertReport =>
  list.reduce((a, b) => ({ applied: a.applied + b.applied, skipped: [...a.skipped, ...b.skipped], keptCreated: [...a.keptCreated, ...b.keptCreated] }), report());

/** Undo stack for review reverts only (editors keep their own). */
export function reviewUndoManager(doc: Y.Doc): Y.UndoManager {
  return new Y.UndoManager([getFiles(doc), getAssets(doc)], { trackedOrigins: new Set([REVERT_ORIGIN]), captureTimeout: 600 });
}
