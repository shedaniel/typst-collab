/**
 * Line arithmetic for line-based edits (replace_lines / insert_text / move_lines). Lines are separated by "\n"; a "\r" before it
 * stays part of the line. Line numbers are 1-based. A position "after line k" is the offset where line k+1 starts (k = 0: file start).
 */
import type { LinePosition } from "../context";
import { ValidationError } from "./errors";

export type { LinePosition };

export const isBlank = (line: string | undefined) => line !== undefined && /^\s*$/.test(line);

export function lineStarts(text: string): number[] {
  const out = [0];
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) out.push(i + 1);
  return out;
}

export const lineAt = (text: string, offset: number) => {
  let n = 1;
  for (let i = text.indexOf("\n"); i !== -1 && i < offset; i = text.indexOf("\n", i + 1)) n++;
  return n;
};

export function checkRange(lineCount: number, startLine: number, endLine: number, path: string) {
  if (!Number.isInteger(startLine) || !Number.isInteger(endLine) || startLine < 1 || endLine < startLine) {
    throw new ValidationError(`Invalid line range ${startLine}-${endLine} (1-based, startLine <= endLine)`);
  }
  if (endLine > lineCount) throw new ValidationError(`${path} has only ${lineCount} line${lineCount === 1 ? "" : "s"}; ${startLine}-${endLine} is out of range`);
}

/** [from, to) of the content of lines s..e (without the newline after line e). */
export function contentSpan(text: string, s: number, e: number) {
  const st = lineStarts(text);
  return { from: st[s - 1]!, to: e < st.length ? st[e]! - 1 : text.length };
}

/**
 * Span that removes lines s..e entirely (including one line break). With `tidy`, a blank line that would end up doubled at the seam
 * (blank line before and after the removed block, or a blank first line left at the file start) is removed as well.
 */
export function removalSpan(text: string, s: number, e: number, tidy: boolean) {
  const st = lineStarts(text);
  const n = st.length;
  const lines = text.split("\n");
  let from: number, to: number;
  if (e < n) { from = st[s - 1]!; to = st[e]!; } else if (s > 1) { from = st[s - 1]! - 1; to = text.length; } else { from = 0; to = text.length; }
  if (tidy && e < n && isBlank(lines[e]) && (s === 1 || isBlank(lines[s - 2]))) {
    if (e + 1 < n) to = st[e + 1]!; // drop the blank line after the block
    else if (s > 1) from = st[s - 2]!; // block was followed only by the final line break: drop the blank line before it
  }
  return { from, to };
}

function quoteOffset(text: string, quote: string, occurrence: number | undefined, path: string): number {
  if (!quote) throw new ValidationError("Quote must not be empty");
  const hits: number[] = [];
  for (let i = text.indexOf(quote); i !== -1; i = text.indexOf(quote, i + 1)) hits.push(i);
  if (hits.length === 0) throw new ValidationError(`Quote not found in ${path}; it must match the file exactly (use read_file to copy it)`);
  if (hits.length > 1 && occurrence === undefined) {
    throw new ValidationError(`Quote occurs ${hits.length} times in ${path} (lines ${hits.slice(0, 10).map((h) => lineAt(text, h)).join(", ")}); quote more context or pass occurrence`);
  }
  const at = hits[(occurrence ?? 1) - 1];
  if (at === undefined) throw new ValidationError(`Quote occurs only ${hits.length} time${hits.length === 1 ? "" : "s"} in ${path}`);
  return at;
}

function exactlyOne(pos: LinePosition) {
  const set = (["afterLine", "beforeLine", "atStart", "atEnd", "afterQuote", "beforeQuote"] as const).filter((k) => pos[k] !== undefined && pos[k] !== false);
  if (set.length !== 1) throw new ValidationError("Give exactly one position: afterLine, beforeLine, atStart, atEnd, afterQuote or beforeQuote");
  return set[0]!;
}

/** Resolve a position to "after line k" (0..lineCount). Quotes resolve to the line containing the quote's end (after) / start (before). */
export function resolveLine(text: string, pos: LinePosition, path: string): number {
  const n = lineStarts(text).length;
  const which = exactlyOne(pos);
  const check = (k: number, label: string) => {
    if (!Number.isInteger(k) || k < 0 || k > n) throw new ValidationError(`${label} is out of range: ${path} has ${n} line${n === 1 ? "" : "s"}`);
    return k;
  };
  switch (which) {
    case "atStart": return 0;
    case "atEnd": return n;
    case "afterLine": return check(pos.afterLine!, `afterLine ${pos.afterLine}`);
    case "beforeLine": return check(pos.beforeLine! - 1, `beforeLine ${pos.beforeLine}`);
    case "afterQuote": { const at = quoteOffset(text, pos.afterQuote!, pos.occurrence, path); return lineAt(text, at + pos.afterQuote!.length - 1); }
    case "beforeQuote": return lineAt(text, quoteOffset(text, pos.beforeQuote!, pos.occurrence, path)) - 1;
  }
}

/** Character offset for insert_text: quotes are character-precise, line positions resolve to the start of the following line. */
export function resolveInsertOffset(text: string, pos: LinePosition, path: string): { offset: number; lineLevel: boolean } {
  const which = exactlyOne(pos);
  if (which === "afterQuote") return { offset: quoteOffset(text, pos.afterQuote!, pos.occurrence, path) + pos.afterQuote!.length, lineLevel: false };
  if (which === "beforeQuote") return { offset: quoteOffset(text, pos.beforeQuote!, pos.occurrence, path), lineLevel: false };
  const k = resolveLine(text, pos, path);
  const st = lineStarts(text);
  return { offset: k < st.length ? st[k]! : text.length, lineLevel: true };
}

/**
 * Text to insert a block of whole lines at `offset` (a line start or the end of `text`), plus where the block starts inside it.
 * Keeps blank-line tidiness: leading/trailing blank lines of the block are dropped where they would double a neighbouring blank
 * line; with `separate`, exactly one blank line is ensured between the block and non-blank neighbours.
 */
export function lineInsertion(text: string, offset: number, block: string, separate: boolean) {
  const before = text.slice(0, offset);
  const after = text.slice(offset);
  const atEnd = after === "";
  const prevLines = before.endsWith("\n") ? before.slice(0, -1).split("\n") : before === "" ? [] : before.split("\n");
  const prev = before === "" ? undefined : prevLines[prevLines.length - 1];
  const next = atEnd ? undefined : after.split("\n")[0];
  let lines = block.split("\n");
  let dropped = 0;
  if (prev === undefined || isBlank(prev) || separate) while (lines.length > 1 && isBlank(lines[0])) { dropped += lines[0]!.length + 1; lines = lines.slice(1); }
  if (next === undefined || isBlank(next) || separate) while (lines.length > 1 && isBlank(lines[lines.length - 1])) lines = lines.slice(0, -1);
  const body = lines.join("\n");
  const needsBreakBefore = before !== "" && !before.endsWith("\n");
  const sepBefore = separate && prev !== undefined && !isBlank(prev) ? "\n" : "";
  const sepAfter = separate && next !== undefined && !isBlank(next) ? "\n" : "";
  const head = (needsBreakBefore ? "\n" : "") + sepBefore;
  const tail = atEnd ? "" : "\n" + sepAfter;
  // At the end of a file that ended with "\n", keep it ending with "\n".
  const endNewline = atEnd && before.endsWith("\n") ? "\n" : "";
  return { insert: head + body + tail + endNewline, blockOffset: head.length, body, dropped };
}
