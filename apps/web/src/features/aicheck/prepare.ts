import { typstParser } from "codemirror-lang-typst/lezer";
import { fileKind } from "~/features/notes/kind";
import { markdownProse } from "~/features/wordcount/count";

/**
 * Text preparation for the AI check. What is sent is the PROSE of a file (no Typst markup, code, math, raw blocks, comments; Markdown
 * syntax lightly stripped), whitespace-tidied, together with a map from every sent character back to its offset in the source. The map
 * is what lets a sentence the detector flags be found again in the file, even when markup sits between its words.
 */

export interface Prepared {
  path: string;
  /** What is sent. */
  text: string;
  /** `map[i]` = offset in the source file of `text[i]` (separators added between blocks map to the next real character). */
  map: number[];
  scope: "file" | "selection";
  /** The part of the source this was made from (`null`: the whole file). */
  range: Span | null;
  words: number;
}

export interface Span { from: number; to: number }

/** Shortest text a check accepts and what the server cuts at (the server's answer in `/api/config` wins when it is known). */
export const DEFAULT_MIN_WORDS = 40;
export const DEFAULT_MAX_CHARS = 15_000;

/* ------------------------------------------------------------------------------------------ words */

const CJK = /[぀-ヿ㐀-鿿가-힯豈-﫿]/gu;
/** Words as the server counts them: whitespace-separated runs, every CJK character one word. */
export function countWords(text: string): number {
  const cjk = text.match(CJK)?.length ?? 0;
  return cjk + (cjk ? text.replace(CJK, " ") : text).trim().split(/\s+/).filter(Boolean).length;
}

/* ------------------------------------------------------------------------------------------ builder */

/** Stands in for markup that is removed without leaving a gap (`Out.add` ignores it). */
const SKIPPED = "\u0001";

class Out {
  text = "";
  map: number[] = [];
  private pending = "";
  private rank = (s: string) => (s === "\n\n" ? 3 : s === "\n" ? 2 : s === " " ? 1 : 0);
  /** Ask for a separator before the next character (the strongest request wins). */
  sep(s: string) { if (this.rank(s) > this.rank(this.pending)) this.pending = s; }
  /** Append `str`, whose first character is at source offset `from`; whitespace runs collapse to one separator. */
  add(str: string, from: number) {
    for (let i = 0; i < str.length; i++) {
      const c = str[i]!;
      if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f​-‏⁠﻿]/.test(c)) continue;
      if (/\s/.test(c)) { this.sep(c === "\n" ? "\n" : " "); continue; }
      if (this.text && this.pending) for (const p of this.pending) { this.text += p; this.map.push(from + i); }
      this.pending = "";
      this.text += c;
      this.map.push(from + i);
    }
  }
}

/* ------------------------------------------------------------------------------------------ Typst */

interface Seg extends Span { block: number }
const SKIP = new Set(["LineComment", "BlockComment", "Raw", "Equation", "Label", "Ref", "Link"]);
/** What is visible text in markup: words, quotes (`don't` is Text SmartQuote Text), `--` and `~`, escaped characters. */
const PROSE = new Set(["Text", "SmartQuote", "Shorthand", "Escape"]);
const BLOCKS = new Set(["Heading", "ListItem", "EnumItem", "TermItem"]);

/** The visible prose of a Typst source: text nodes of the markup (headings, lists, content blocks included), clipped to `range`. */
function typstSegments(text: string, range: Span): Seg[] {
  const out: Seg[] = [];
  const blocks: number[] = [];
  typstParser.parse(text).iterate({
    enter(node) {
      if (SKIP.has(node.name)) return false;
      if (BLOCKS.has(node.name)) blocks.push(node.from);
      if (PROSE.has(node.name)) {
        const from = Math.max(node.name === "Escape" ? node.from + 1 : node.from, range.from), to = Math.min(node.to, range.to); // `\#` is the character `#`
        if (from < to) out.push({ from, to, block: blocks.length ? blocks[blocks.length - 1]! : -1 });
      }
      return undefined;
    },
    leave(node) { if (BLOCKS.has(node.name)) blocks.pop(); },
  });
  return out;
}

/** What separates two prose runs, judged from the source between them. */
function gapSeparator(gap: string, a: Seg, b: Seg): string {
  const nl = gap.split("\n").length - 1;
  if (nl >= 2 || /\n[ \t]*\n/.test(gap)) return "\n\n";
  if (nl === 1) return a.block !== b.block && (a.block !== -1 || b.block !== -1) ? "\n" : " "; // a heading / list item ends its line; a soft wrap does not
  return /[ \t]/.test(gap) ? " " : ""; // `*bold*ly` stays one word
}

function prepareTypst(text: string, range: Span): Out {
  const out = new Out();
  const segs = typstSegments(text, range);
  segs.forEach((s, i) => {
    if (i > 0) out.sep(gapSeparator(text.slice(segs[i - 1]!.to, s.from), segs[i - 1]!, s));
    const str = text.slice(s.from, s.to);
    if (str === "~") out.sep(" "); // a non-breaking space
    else out.add(str, s.from);
  });
  return out;
}

/* ------------------------------------------------------------------------------------------ Markdown / plain text */

/** Markdown syntax that is not prose, blanked with spaces (offsets stay put). Light on purpose: headings, lists, quotes, emphasis, link brackets, tables. */
function stripMarkdownMarks(line: string): { text: string; block: boolean; skip?: boolean } {
  const blank = (m: string) => " ".repeat(m.length);
  const drop = (m: string) => SKIPPED.repeat(m.length); // inline syntax: not even a space is left, so `**bold**ly` stays one word
  let block = false;
  let t = line;
  if (/^ {0,3}([-*_])(?:\s*\1){2,}\s*$/.test(t)) return { text: blank(t), block: true }; // horizontal rule
  if (/^[\s|:-]+$/.test(t) && t.includes("|") && t.includes("-")) return { text: "", block: true, skip: true }; // table separator row
  const lead = /^(\s*(?:>\s?)*)(#{1,6}\s+|[-*+]\s+|\d{1,9}[.)]\s+)?/.exec(t);
  if (lead && (lead[1]!.includes(">") || lead[2])) { block = true; t = blank(lead[0]) + t.slice(lead[0].length); }
  t = t.replace(/\s#+\s*$/, blank).replace(/^(\s*)\[[ xX]\]\s/, (m) => blank(m)); // closing #s of a heading, task-list boxes
  t = t.replace(/\*{1,3}|~~/g, drop)
    .replace(/(?<![\p{L}\p{N}])_{1,3}(?=\S)|(?<=\S)_{1,3}(?![\p{L}\p{N}])/gu, drop)
    .replace(/!?\[|\]/g, drop);
  if (t.includes("|")) { t = t.replace(/\|/g, blank); block = true; }
  return { text: t, block };
}

function prepareLines(text: string, range: Span, markdown: boolean): Out {
  const out = new Out();
  // link targets first (markdownProse would leave spaces: "a link text ."), then code, fences, front matter and URLs
  const vis = markdown ? markdownProse(text.replace(/\]\([^)]{0,2000}\)/g, (m) => SKIPPED.repeat(m.length))) : text;
  let offset = 0, prevBlock = false, started = false, blankRun = true;
  for (const raw of vis.split("\n")) {
    const lineFrom = offset;
    offset += raw.length + 1;
    if (lineFrom >= range.to) break;
    if (lineFrom + raw.length < range.from) continue;
    const from = Math.max(lineFrom, range.from), to = Math.min(lineFrom + raw.length, range.to);
    const clipped = raw.slice(from - lineFrom, to - lineFrom);
    const { text: line, block, skip } = markdown ? stripMarkdownMarks(clipped) : { text: clipped, block: false, skip: false };
    if (skip) continue;
    if (!line.replace(/\u0001/g, "").trim()) { if (started) blankRun = true; continue; }
    if (started) out.sep(blankRun ? "\n\n" : prevBlock || block ? "\n" : " ");
    out.add(line, from);
    started = true; blankRun = false; prevBlock = block;
  }
  return out;
}

/* ------------------------------------------------------------------------------------------ public API */

/** Prepare `source` (the whole file) for sending. `range`: only the part of it that is selected. */
export function prepareText(source: string, path: string, range?: Span | null): Prepared {
  const r: Span = range && range.to > range.from ? { from: Math.max(0, range.from), to: Math.min(source.length, range.to) } : { from: 0, to: source.length };
  const kind = fileKind(path);
  const out = kind === "typst" ? prepareTypst(source, r) : prepareLines(source, r, kind === "markdown");
  const selection = !!range && range.to > range.from;
  return { path, text: out.text, map: out.map, scope: selection ? "selection" : "file", range: selection ? r : null, words: countWords(out.text) };
}

/** The part of `p` that fits `max` characters, cut at the last paragraph boundary (else line, sentence, space) before it. Never cuts silently: the caller asks for it. */
export function firstChunk(p: Prepared, max: number): Prepared {
  if (p.text.length <= max) return p;
  const head = p.text.slice(0, max + 1);
  const floor = Math.floor(max * 0.4);
  let cut = head.lastIndexOf("\n\n");
  if (cut < floor) cut = head.lastIndexOf("\n");
  if (cut < floor) { const m = [...head.matchAll(/[.!?。！？…]["')\]”’]*\s/g)].pop(); cut = m ? m.index! + m[0].length - 1 : -1; }
  if (cut < floor) cut = head.lastIndexOf(" ");
  if (cut < floor) cut = max;
  const text = p.text.slice(0, cut).trimEnd();
  return { ...p, text, map: p.map.slice(0, text.length), words: countWords(text) };
}

/* ------------------------------------------------------------------------------------------ find flagged sentences again */

const FOLD: Record<string, string> = { "‘": "'", "’": "'", "‚": "'", "“": '"', "”": '"', "„": '"', "–": "-", "—": "-", "−": "-", "…": ".", " ": " " };
const fold = (c: string) => { const f = FOLD[c] ?? c.toLowerCase(); return f.length === 1 ? f : c; };

/** Whitespace collapsed, punctuation variants folded, lower-cased; `idx[i]` = index in `s` of the i-th returned character. */
function normalise(s: string): { s: string; idx: number[] } {
  let out = "";
  const idx: number[] = [];
  let space = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (/\s/.test(c)) { space = out.length > 0; continue; }
    if (space) { out += " "; idx.push(i); space = false; }
    out += fold(c);
    idx.push(i);
  }
  return { s: out, idx };
}

/**
 * Where each flagged sentence is in the source: [from, to) offsets, or `null` when it cannot be found. The match is on whitespace-normalised
 * text, so markup between words does not matter; a sentence that occurs more than once is matched to successive occurrences in order, and a
 * flagged entry that spans two sentences is still one match.
 */
export function locateSentences(p: Prepared, sentences: readonly string[]): (Span | null)[] {
  const hay = normalise(p.text);
  const used = new Set<number>();
  let cursor = 0;
  return sentences.map((sentence) => {
    const needle = normalise(sentence).s;
    if (!needle) return null;
    const find = (start: number) => {
      let at = hay.s.indexOf(needle, start);
      while (at >= 0 && used.has(at)) at = hay.s.indexOf(needle, at + 1);
      return at;
    };
    let at = find(cursor);
    if (at < 0) at = find(0);
    if (at < 0) return null;
    used.add(at);
    cursor = at + needle.length;
    const first = p.map[hay.idx[at]!], last = p.map[hay.idx[at + needle.length - 1]!];
    return first === undefined || last === undefined ? null : { from: first, to: last + 1 };
  });
}

/** 1-based line and column of a source offset (what the workspace `goto` takes). */
export function lineColumn(source: string, offset: number): { line: number; column: number } {
  let line = 1, last = -1;
  for (let i = source.indexOf("\n"); i >= 0 && i < offset; i = source.indexOf("\n", i + 1)) { line++; last = i; }
  return { line, column: offset - last };
}
