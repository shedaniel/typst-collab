import { diffChars, diffLines } from "diff";
import type { AssetMeta } from "@typst-collab/shared";

export interface FileChange { path: string; status: "added" | "removed" | "modified"; added: number; removed: number }
export interface AssetChange { path: string; status: "added" | "removed" | "changed" | "renamed"; from?: string }

/**
 * One contiguous changed region: `base[fromA, toA)` became `cur[fromB, toB)`. `fresh` lists the sub-ranges of `curText` (relative
 * offsets) that are new since the baseline; text the hunk merely kept from the baseline is not part of it.
 */
export interface Hunk { fromA: number; toA: number; fromB: number; toB: number; baseText: string; curText: string; fresh: [number, number][] }

const MAX_CHAR_DIFF = 20_000;
function freshRanges(base: string, cur: string): [number, number][] {
  if (!cur) return [];
  if (!base || base.length + cur.length > MAX_CHAR_DIFF) return [[0, cur.length]];
  const out: [number, number][] = [];
  let b = 0;
  for (const part of diffChars(base, cur)) {
    if (part.removed) continue;
    if (part.added) out.push([b, b + part.value.length]);
    b += part.value.length;
  }
  return out;
}

/** Line-based hunks between the baseline and the current text, with exact UTF-16 offsets on both sides. */
export function hunks(base: string, cur: string): Hunk[] {
  const out: Hunk[] = [];
  let a = 0, b = 0;
  let open: Hunk | null = null;
  for (const part of diffLines(base, cur)) {
    const len = part.value.length;
    if (!part.added && !part.removed) {
      if (open) { out.push(open); open = null; }
      a += len; b += len;
      continue;
    }
    open ??= { fromA: a, toA: a, fromB: b, toB: b, baseText: "", curText: "", fresh: [] };
    if (part.removed) { open.toA += len; open.baseText += part.value; a += len; }
    else { open.toB += len; open.curText += part.value; b += len; }
  }
  if (open) out.push(open);
  for (const h of out) h.fresh = freshRanges(h.baseText, h.curText);
  return out;
}

const lineCount = (s: string) => (s ? s.split("\n").length - (s.endsWith("\n") ? 1 : 0) : 0);

export function diffFiles(base: Record<string, string>, now: Record<string, string>): FileChange[] {
  const out: FileChange[] = [];
  for (const path of new Set([...Object.keys(base), ...Object.keys(now)])) {
    const a = base[path], b = now[path];
    if (a === b) continue;
    if (a === undefined) out.push({ path, status: "added", added: lineCount(b!), removed: 0 });
    else if (b === undefined) out.push({ path, status: "removed", added: 0, removed: lineCount(a) });
    else {
      let added = 0, removed = 0;
      for (const h of hunks(a, b)) { added += lineCount(h.curText); removed += lineCount(h.baseText); }
      out.push({ path, status: "modified", added, removed });
    }
  }
  return out.sort((x, y) => x.path.localeCompare(y.path));
}

/** Asset differences; a removed + an added asset with the same content hash count as a rename. */
export function diffAssets(base: Record<string, AssetMeta>, now: Record<string, AssetMeta>): AssetChange[] {
  const added = Object.keys(now).filter((p) => !base[p]);
  const removed = Object.keys(base).filter((p) => !now[p]);
  const out: AssetChange[] = [];
  const usedRemoved = new Set<string>();
  for (const p of added) {
    const src = removed.find((r) => !usedRemoved.has(r) && base[r]!.hash === now[p]!.hash);
    if (src) { usedRemoved.add(src); out.push({ path: p, status: "renamed", from: src }); }
    else out.push({ path: p, status: "added" });
  }
  for (const p of removed) if (!usedRemoved.has(p)) out.push({ path: p, status: "removed" });
  for (const p of Object.keys(now)) if (base[p] && base[p]!.hash !== now[p]!.hash) out.push({ path: p, status: "changed" });
  return out.sort((x, y) => x.path.localeCompare(y.path));
}

export type HunkCheck =
  | { ok: true; from: number; to: number }
  | { ok: false; reason: "gone" | "changed" | "human"; by?: string[] };

/**
 * May this hunk be reverted? Only when its anchored range still holds exactly the text the reviewer saw (`hunk.curText`) and none
 * of its new characters were typed by a person (`humanAuthorsIn` lists people whose characters lie in a range) — otherwise a later
 * human edit would be clobbered. `start`/`end` are the anchor's current absolute positions (null when the anchored text is gone).
 */
export function checkHunk(
  live: string, start: number | null, end: number | null, hunk: Pick<Hunk, "curText" | "fresh">, humanAuthorsIn: (from: number, to: number) => string[],
): HunkCheck {
  if (start === null || end === null) return { ok: false, reason: hunk.curText ? "gone" : "changed" };
  const from = Math.min(start, end), to = Math.max(start, end);
  if (live.slice(from, to) !== hunk.curText) return { ok: false, reason: "changed" };
  const by = [...new Set(hunk.fresh.flatMap(([s, e]) => humanAuthorsIn(from + s, from + e)))];
  if (by.length) return { ok: false, reason: "human", by };
  return { ok: true, from, to };
}
