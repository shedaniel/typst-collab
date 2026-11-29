import { lexRegions, regionAt } from "./lex";

/**
 * Headings and sections of one Typst file, and precise section moves.
 *
 * A section is a heading line plus everything up to the next heading of the same or a shallower level (or the end
 * of the file), so it carries its sub-headings. Moves are expressed as a change list in ORIGINAL coordinates (one
 * deletion + one insertion, plus heading-marker edits folded into the inserted text), so they apply as a single
 * CodeMirror transaction / Y.Text transaction and undo in one step.
 */

export interface Heading {
  /** Offset of the start of the heading's line. */
  from: number;
  /** Offset of the end of the heading's line (before the line break). */
  lineEnd: number;
  /** Offset of the first `=`. */
  marker: number;
  level: number;
  title: string;
  /** 0-based line number. */
  line: number;
}

export interface TextChange { from: number; to: number; insert: string }

export interface MoveResult {
  changes: TextChange[];
  /** Where the moved section's heading line starts in the NEW document. */
  newFrom: number;
  /** New level of the moved heading. */
  newLevel: number;
}

const HEADING_LINE = /^([ \t]*)(=+)(?=[ \t]|$)[ \t]*(.*)$/;

export const cleanTitle = (raw: string) => raw.replace(/\s*<[\w:.-]+>\s*$/, "").replace(/\s+/g, " ").trim();

/** Headings found by scanning the text (headings inside raw blocks and comments are ignored). */
export function scanHeadings(text: string): Heading[] {
  const regions = lexRegions(text);
  const out: Heading[] = [];
  let pos = 0, line = 0;
  while (pos <= text.length) {
    let end = text.indexOf("\n", pos);
    if (end < 0) end = text.length;
    const raw = text.slice(pos, end).replace(/\r$/, "");
    const m = HEADING_LINE.exec(raw);
    if (m) {
      const marker = pos + m[1]!.length;
      const r = regionAt(regions, marker);
      if (!r || r.kind === "string") out.push({ from: pos, lineEnd: pos + raw.length, marker, level: m[2]!.length, title: cleanTitle(m[3] ?? ""), line });
    }
    if (end >= text.length) break;
    pos = end + 1;
    line++;
  }
  return out;
}

/** Exclusive end offset of heading `i`'s section. */
export function sectionEnd(text: string, hs: Heading[], i: number): number {
  const lvl = hs[i]!.level;
  for (let j = i + 1; j < hs.length; j++) if (hs[j]!.level <= lvl) return hs[j]!.from;
  return text.length;
}

/** Index of the last heading inside heading `i`'s section (i itself when it has no sub-headings). */
export function subtreeLast(hs: Heading[], i: number): number {
  let j = i;
  while (j + 1 < hs.length && hs[j + 1]!.level > hs[i]!.level) j++;
  return j;
}

/** Deepest section containing `pos` (the last heading starting at or before it), or -1 before the first heading. */
export function sectionAt(hs: Heading[], pos: number): number {
  let found = -1;
  for (let i = 0; i < hs.length && hs[i]!.from <= pos; i++) found = i;
  return found;
}

/** Index of the parent heading (nearest previous heading with a smaller level), or -1. */
export function parentOf(hs: Heading[], i: number): number {
  for (let j = i - 1; j >= 0; j--) if (hs[j]!.level < hs[i]!.level) return j;
  return -1;
}

export function previousSibling(hs: Heading[], i: number): number {
  const lvl = hs[i]!.level;
  for (let j = i - 1; j >= 0; j--) {
    if (hs[j]!.level < lvl) return -1;
    if (hs[j]!.level === lvl) return j;
  }
  return -1;
}

export function nextSibling(hs: Heading[], i: number): number {
  const j = subtreeLast(hs, i) + 1;
  return j < hs.length && hs[j]!.level === hs[i]!.level ? j : -1;
}

const isBlank = (s: string) => /^[ \t\r]*$/.test(s);

/** Does this file separate headings from the previous paragraph with a blank line? (majority vote, default yes) */
function usesBlankLines(text: string, hs: Heading[]): boolean {
  let yes = 0, no = 0;
  for (const h of hs) {
    if (h.from === 0) continue;
    const before = text.slice(0, h.from - 1);
    const prevLine = before.slice(before.lastIndexOf("\n") + 1);
    if (isBlank(prevLine)) yes++; else no++;
  }
  return yes >= no;
}

/** Shift every heading marker inside `block` (whose heading lines are listed with offsets relative to the block). */
function relevel(block: string, rel: { marker: number; level: number }[], delta: number): string {
  if (!delta) return block;
  let out = "", at = 0;
  for (const h of rel) {
    out += block.slice(at, h.marker) + "=".repeat(Math.max(1, h.level + delta));
    at = h.marker + h.level;
  }
  return out + block.slice(at);
}

/**
 * Move section `src` so it starts right before heading `before` (an index into `hs`, or `hs.length` for the end of
 * the file), giving its heading `level` (sub-headings shift by the same amount, never above level 1).
 * Returns null for impossible moves (into its own subtree) and for no-ops.
 */
export function moveSection(text: string, hs: Heading[], src: number, before: number, level?: number): MoveResult | null {
  const h = hs[src];
  if (!h) return null;
  const last = subtreeLast(hs, src);
  if (before > src && before <= last) return null; // into itself
  const newLevel = Math.max(1, level ?? h.level);
  const delta = newLevel - h.level;
  const secFrom = h.from;
  const secTo = sectionEnd(text, hs, src);
  // a section's own extent can end before `last` sub-heading's section if levels are irregular; take the larger
  const blockEnd = Math.max(secTo, last + 1 < hs.length ? hs[last + 1]!.from : text.length);
  const adjacent = before === src || before === last + 1;
  if (adjacent && delta === 0) return null;

  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const endsWithNewline = text.endsWith("\n");
  const blank = usesBlankLines(text, hs);

  // the block, without trailing blank lines / final newline; heading markers re-levelled
  const rawBlock = text.slice(secFrom, blockEnd);
  const rel = hs.slice(src, last + 1).map((x) => ({ marker: x.marker - secFrom, level: x.level }));
  const core = relevel(rawBlock, rel, delta).replace(/(?:\r?\n[ \t\r]*)*$/, "");

  if (adjacent) {
    // only the levels change: edit the markers in place
    const changes = rel.map((x) => ({ from: secFrom + x.marker, to: secFrom + x.marker + x.level, insert: "=".repeat(Math.max(1, x.level + delta)) }));
    return { changes, newFrom: secFrom, newLevel };
  }

  const atEnd = before >= hs.length;
  const insertAt = atEnd ? text.length : hs[before]!.from;

  // ---- deletion (leave the gap tidy)
  let del: TextChange;
  if (blockEnd >= text.length) {
    // the last section goes away: also drop the blank lines that separated it, keep the final newline as it was
    let a = secFrom;
    while (a > 0) {
      const prevStart = text.lastIndexOf("\n", a - 2) + 1;
      if (a - 1 < 0 || !isBlank(text.slice(prevStart, a - 1))) break;
      a = prevStart;
    }
    // `a` is the start of the first blank line before the section (or secFrom); cut from the previous line break
    const cut = a > 0 ? a - (text.slice(a - 2, a) === "\r\n" ? 2 : 1) : 0;
    del = { from: cut, to: text.length, insert: cut > 0 && endsWithNewline ? eol : "" };
  } else {
    del = { from: secFrom, to: blockEnd, insert: "" };
  }

  // ---- insertion
  let insert: string;
  let lead = "";
  if (atEnd) {
    if (text.length && !text.endsWith("\n")) lead += eol;
    if (blank && text.length && !/\n[ \t\r]*\r?\n$/.test(text)) lead += eol;
    insert = lead + core + (endsWithNewline ? eol : "");
  } else {
    // before a heading: the previous section keeps its own trailing blank lines, we bring ours
    const prefix = text.slice(0, insertAt);
    if (insertAt > 0 && blank && !/(^|\n)[ \t\r]*\r?\n$/.test(prefix) && prefix.endsWith("\n")) lead = eol;
    insert = lead + core + eol + (blank ? eol : "");
  }

  const ins: TextChange = { from: insertAt, to: insertAt, insert };
  const changes = [del, ins].sort((x, y) => x.from - y.from || (x.to - x.from) - (y.to - y.from));

  // new start of the heading: insertion position mapped through the deletion
  let newFrom = insertAt;
  if (del.from < insertAt) newFrom -= (del.to - del.from) - del.insert.length;
  newFrom += lead.length;
  return { changes, newFrom, newLevel };
}

/** Keyboard move: swap with the previous / next sibling. */
export function moveSectionBySibling(text: string, hs: Heading[], i: number, dir: -1 | 1): MoveResult | null {
  if (dir < 0) {
    const p = previousSibling(hs, i);
    return p < 0 ? null : moveSection(text, hs, i, p);
  }
  const n = nextSibling(hs, i);
  return n < 0 ? null : moveSection(text, hs, i, subtreeLast(hs, n) + 1);
}

/** Apply a change list (original coordinates) to a string. Used by tests and as a reference. */
export function applyChanges(text: string, changes: TextChange[]): string {
  let out = text;
  for (const c of [...changes].sort((a, b) => b.from - a.from)) out = out.slice(0, c.from) + c.insert + out.slice(c.to);
  return out;
}

/** Levels a heading may take at a drop position: 1 … one deeper than the heading just above (ignoring `src`'s subtree). */
export function levelRangeAt(hs: Heading[], src: number, before: number): { min: number; max: number } {
  const last = subtreeLast(hs, src);
  let prev = before - 1;
  while (prev >= src && prev <= last) prev = src - 1;
  return { min: 1, max: prev >= 0 ? hs[prev]!.level + 1 : Math.max(hs[src]!.level, hs[before]?.level ?? 1) };
}
