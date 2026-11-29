import * as Y from "yjs";
import { getAssets, getFiles, type AssetMeta } from "@typst-collab/shared";
import { checkHunk, type Hunk, type HunkCheck } from "./model";

export const REVERT_ORIGIN = "review-revert";

/** A hunk pinned to the live Y.Text with relative positions, so concurrent edits elsewhere do not shift it. */
export interface AnchoredHunk extends Hunk { start: Y.RelativePosition; end: Y.RelativePosition }

export function anchorHunks(ytext: Y.Text, list: Hunk[]): AnchoredHunk[] {
  return list.map((h) => ({
    ...h,
    start: Y.createRelativePositionFromTypeIndex(ytext, h.fromB, 0),
    end: Y.createRelativePositionFromTypeIndex(ytext, h.toB, -1),
  }));
}

export function locate(doc: Y.Doc, ytext: Y.Text, h: AnchoredHunk, humanAuthorsIn: (from: number, to: number) => string[]): HunkCheck {
  const abs = (rp: Y.RelativePosition) => { const p = Y.createAbsolutePositionFromRelativePosition(rp, doc); return p && p.type === ytext ? p.index : null; };
  return checkHunk(ytext.toString(), abs(h.start), abs(h.end), h, humanAuthorsIn);
}

export interface RevertResult { applied: number; skipped: { hunk: AnchoredHunk; check: Exclude<HunkCheck, { ok: true }> }[] }

/**
 * Put the baseline text back for every hunk that passes `locate` (all in one transaction with origin "review-revert", applied
 * back to front so offsets stay valid). Hunks that fail are reported, never forced — unless `force` (explicit "revert anyway").
 */
export function revertHunks(doc: Y.Doc, path: string, list: AnchoredHunk[], humanAuthorsIn: (from: number, to: number) => string[], force = false): RevertResult {
  const ytext = getFiles(doc).get(path);
  const res: RevertResult = { applied: 0, skipped: [] };
  if (!ytext) return res;
  const plan: { from: number; to: number; text: string }[] = [];
  for (const h of list) {
    const c = locate(doc, ytext, h, force ? () => [] : humanAuthorsIn);
    if (c.ok) plan.push({ from: c.from, to: c.to, text: h.baseText });
    else res.skipped.push({ hunk: h, check: c });
  }
  plan.sort((a, b) => b.from - a.from);
  doc.transact(() => {
    for (const p of plan) {
      if (p.to > p.from) ytext.delete(p.from, p.to - p.from);
      if (p.text) ytext.insert(p.from, p.text);
    }
  }, REVERT_ORIGIN);
  res.applied = plan.length;
  return res;
}

/** Bring back a text file or asset the session deleted (asset blobs stay in storage while a version references them). */
export function restoreFile(doc: Y.Doc, path: string, text: string) {
  doc.transact(() => { if (!getFiles(doc).has(path)) getFiles(doc).set(path, new Y.Text(text)); }, REVERT_ORIGIN);
}
export function restoreAsset(doc: Y.Doc, path: string, meta: AssetMeta) {
  doc.transact(() => getAssets(doc).set(path, { ...meta }), REVERT_ORIGIN);
}
export function removePath(doc: Y.Doc, path: string) {
  doc.transact(() => { getFiles(doc).delete(path); getAssets(doc).delete(path); }, REVERT_ORIGIN);
}

/** Undo stack for review reverts only (editors keep their own). */
export function reviewUndoManager(doc: Y.Doc): Y.UndoManager {
  return new Y.UndoManager([getFiles(doc), getAssets(doc)], { trackedOrigins: new Set([REVERT_ORIGIN]), captureTimeout: 600 });
}
