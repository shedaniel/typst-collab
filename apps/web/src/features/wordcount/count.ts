import { typstParser } from "codemirror-lang-typst/lezer";
import { extname, isTypstPath } from "@typst-collab/shared";
import { fileKind, isNotePath } from "~/features/notes/kind";

export interface CountOptions {
  /** Count words inside // and block comments. */
  comments: boolean;
  /** Count words inside raw/code blocks. */
  raw: boolean;
  /** Count equations (each word-like run of letters in math). */
  math: boolean;
  /** Count every CJK character as one word. */
  cjk: boolean;
}

export const DEFAULT_COUNT_OPTIONS: CountOptions = { comments: false, raw: false, math: false, cjk: true };

export interface Counts { words: number; chars: number; charsNoSpace: number }
export const EMPTY: Counts = { words: 0, chars: 0, charsNoSpace: 0 };

const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu;
const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff]/gu;

/** Words in a plain run of prose. Hyphenated and apostrophised words count once; CJK characters count one each. */
export function countRun(text: string, cjk: boolean): Counts {
  let words = 0;
  if (cjk) {
    const cjkChars = text.match(CJK)?.length ?? 0;
    words += cjkChars;
    if (cjkChars) text = text.replace(CJK, " ");
  }
  words += text.match(WORD)?.length ?? 0;
  const chars = text.replace(/\s+/g, " ").trim().length;
  return { words, chars, charsNoSpace: text.replace(/\s/g, "").length };
}

export interface Span { from: number; to: number }

/**
 * The prose of a Markdown note with everything that is not prose replaced by spaces (so offsets stay put): fenced and indented code,
 * inline code, link and image targets, bare URLs, HTML tags and comments, reference definitions and front matter. Line based and
 * linear: no pattern here can backtrack badly on hostile input.
 */
export function markdownProse(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let fence: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const blank = () => " ".repeat(line.length);
    if (i === 0 && line.trim() === "---") { // YAML front matter
      let end = -1;
      for (let j = 1; j < lines.length && j < 200; j++) if (lines[j]!.trim() === "---" || lines[j]!.trim() === "...") { end = j; break; }
      if (end > 0) { for (let j = 0; j <= end; j++) out.push(" ".repeat(lines[j]!.length)); i = end; continue; }
    }
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) { out.push(blank()); if (f && f[1]![0] === fence[0] && f[1]!.length >= fence.length && line.trim() === f[1]) fence = null; continue; }
    if (f) { fence = f[1]!; out.push(blank()); continue; }
    if (/^( {4}|\t)\S/.test(line) && (out.length === 0 || /^\s*$/.test(out[out.length - 1]!))) { out.push(blank()); continue; } // indented code after a blank line
    if (/^ {0,3}\[[^\]]{1,200}\]:\s/.test(line)) { out.push(blank()); continue; } // [ref]: https://…
    out.push(line
      .replace(/`+[^`]*`+/g, (m) => " ".repeat(m.length))
      .replace(/\]\([^)]{0,2000}\)/g, (m) => " ".repeat(m.length))
      .replace(/<!--.*?-->|<\/?[A-Za-z][^>]{0,500}>/g, (m) => " ".repeat(m.length))
      .replace(/(?:https?|ftp):\/\/[^\s<>)]+|www\.[^\s<>)]+/g, (m) => " ".repeat(m.length)));
  }
  return out.join("\n");
}

/** Spans of the words of one prose run, offset by `base`: one per CJK character (when `cjk`), one per other word. Same rules as `countRun`. */
function runSpans(text: string, base: number, cjk: boolean, out: Span[]) {
  if (cjk) {
    for (const m of text.matchAll(CJK)) out.push({ from: base + m.index!, to: base + m.index! + m[0].length });
    text = text.replace(CJK, " "); // BMP characters: offsets stay put
  }
  for (const m of text.matchAll(WORD)) out.push({ from: base + m.index!, to: base + m.index! + m[0].length });
}

/**
 * Where the counted words are: exactly the words `countSource` counts (same tokenizer, same exclusions), as [from, to) offsets
 * into `text`, in order. The word share by author is computed over these spans, so its total equals the word count.
 */
export function wordSpans(text: string, path: string, opts: CountOptions): Span[] {
  const out: Span[] = [];
  const blank = (from: number, to: number, re?: RegExp) => { const s = text.slice(from, to); return re ? s.replace(re, (m) => " ".repeat(m.length)) : s; };
  if (!isTypstPath(path)) {
    const ext = extname(path);
    if (ext === "bib" || ext === "json" || ext === "yml" || ext === "yaml" || ext === "toml" || ext === "csv" || ext === "tsv") return out;
    runSpans(fileKind(path) === "markdown" ? markdownProse(text) : text, 0, opts.cjk, out);
    return out.sort((a, b) => a.from - b.from);
  }
  typstParser.parse(text).iterate({
    enter(node) {
      switch (node.name) {
        case "Text": runSpans(text.slice(node.from, node.to), node.from, opts.cjk, out); return undefined;
        case "LineComment": case "BlockComment":
          if (opts.comments) runSpans(blank(node.from, node.to, /^\/\/|^\/\*|\*\/$/g), node.from, opts.cjk, out);
          return false;
        case "Raw": if (opts.raw) runSpans(blank(node.from, node.to, /`/g), node.from, opts.cjk, out); return false;
        case "Equation": if (opts.math) runSpans(blank(node.from, node.to, /\$/g), node.from, opts.cjk, out); return false;
        case "Label": case "Ref": case "Link": return false;
        default: return undefined;
      }
    },
  });
  return out.sort((a, b) => a.from - b.from);
}

const add = (a: Counts, b: Counts): Counts => ({ words: a.words + b.words, chars: a.chars + b.chars, charsNoSpace: a.charsNoSpace + b.charsNoSpace });

/**
 * Counts the visible prose of a Typst source, from the syntax tree. What counts: text in markup (including content
 * blocks `[...]`, headings, list items, captions, table cells). What does not: `#` code, function and variable names,
 * string literals (they may not render), labels, references, links, comments and, by default, raw blocks and math.
 * `#include`d files are separate entries in the project list, so nothing is counted twice.
 */
export function countSource(text: string, path: string, opts: CountOptions): Counts {
  if (!isTypstPath(path)) {
    const ext = extname(path);
    if (ext === "bib" || ext === "json" || ext === "yml" || ext === "yaml" || ext === "toml" || ext === "csv" || ext === "tsv") return EMPTY;
    return countRun(fileKind(path) === "markdown" ? markdownProse(text) : text, opts.cjk);
  }
  const tree = typstParser.parse(text);
  let total = EMPTY;
  const strip = (from: number, to: number, re: RegExp) => text.slice(from, to).replace(re, " ");
  tree.iterate({
    enter(node) {
      switch (node.name) {
        case "Text": total = add(total, countRun(text.slice(node.from, node.to), opts.cjk)); return undefined;
        case "LineComment": case "BlockComment":
          if (opts.comments) total = add(total, countRun(strip(node.from, node.to, /^\/\/|^\/\*|\*\/$/g), opts.cjk));
          return false;
        case "Raw": if (opts.raw) total = add(total, countRun(strip(node.from, node.to, /`/g), opts.cjk)); return false;
        case "Equation": if (opts.math) total = add(total, countRun(strip(node.from, node.to, /\$/g), opts.cjk)); return false;
        case "Label": case "Ref": case "Link": return false;
        default: return undefined;
      }
    },
  });
  return total;
}

/* ------------------------------------------------------------------------------------------ exclusion globs
 * The glob list lives in the shared document: anyone who can edit may write anything into it, and every collaborator's tab evaluates it.
 * So there is no regular expression anywhere here: matching is linear (two pointers, no backtracking blow-up), and the list and each
 * pattern are capped, so a hostile value costs a few thousand steps at most.
 */

export const MAX_GLOB_LENGTH = 200;
export const MAX_GLOBS = 50;

/** A pattern the word counter accepts: a non-empty path-like string of reasonable length, without control characters. */
export const validGlob = (g: unknown): g is string => typeof g === "string" && g.trim().length > 0 && g.length <= MAX_GLOB_LENGTH && !/[\u0000-\u001f\u007f]/.test(g);

/** Whatever the document holds, as a harmless list: only valid patterns, no more than MAX_GLOBS, de-duplicated. */
export function sanitizeGlobs(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  for (const g of list) { if (validGlob(g) && !out.includes(g)) out.push(g); if (out.length >= MAX_GLOBS) break; }
  return out;
}

/** One path segment against one pattern segment: `*` any run of characters, `?` one character. Iterative, O(pattern x segment) worst case with a single backtrack point. */
function segmentMatch(p: string, s: string): boolean {
  let pi = 0, si = 0, star = -1, mark = 0;
  while (si < s.length) {
    if (pi < p.length && (p[pi] === "?" || p[pi] === s[si])) { pi++; si++; }
    else if (pi < p.length && p[pi] === "*") { star = pi++; mark = si; }
    else if (star >= 0) { pi = star + 1; si = ++mark; }
    else return false;
  }
  while (pi < p.length && p[pi] === "*") pi++;
  return pi === p.length;
}

/** Pattern segments against path segments; a segment that is exactly `**` stands for any number of folders (including none). Same single-backtrack-point scheme, one level up. */
function segmentsMatch(ps: string[], ss: string[]): boolean {
  let pi = 0, si = 0, star = -1, mark = 0;
  while (si < ss.length) {
    if (pi < ps.length && ps[pi] !== "**" && segmentMatch(ps[pi]!, ss[si]!)) { pi++; si++; }
    else if (pi < ps.length && ps[pi] === "**") { star = pi++; mark = si; }
    else if (star >= 0) { pi = star + 1; si = ++mark; }
    else return false;
  }
  while (pi < ps.length && ps[pi] === "**") pi++;
  return pi === ps.length;
}

/**
 * Does `path` match the glob? `*` stays inside a folder, `?` is one character, a whole segment `**` crosses folders (`appendix/**`,
 * `chapters/*​/draft.typ`). A pattern without wildcards is that exact path or a folder (everything below it). A pattern without a slash
 * (`*.bib`) also matches inside folders, like .gitignore. (A `**` that is not a whole segment behaves like `*`.)
 */
export function globMatch(glob: string, path: string): boolean {
  if (!validGlob(glob)) return false;
  const g = glob.trim().replace(/^\/+/, "").replace(/\/+$/, "");
  if (!g) return false;
  if (!/[*?]/.test(g)) return path === g || path.startsWith(`${g}/`);
  const ps = g.split("/"), ss = path.split("/");
  if (ps.length > 1) return segmentsMatch(ps, ss);
  for (let i = 0; i < ss.length; i++) if (segmentsMatch(ps, ss.slice(i))) return true; // a bare pattern matches at any depth
  return false;
}

/**
 * Is `path` left out of the project total? A pattern excludes what it matches; a pattern starting with `+` brings a file back in.
 * Notes (`.md`, `.txt`) are not part of the document: they are out of the total unless a `+` pattern (the checkbox in the word-count
 * panel writes `+path`) includes them. The per-file counts and the author shares of a note work either way.
 */
export function isExcluded(path: string, patterns: string[]): boolean {
  let off = false, on = false;
  for (const p of sanitizeGlobs(patterns)) {
    if (p.startsWith("+")) { if (!on && globMatch(p.slice(1), path)) on = true; }
    else if (!off && globMatch(p, path)) off = true;
  }
  return off || (isNotePath(path) && !on);
}
