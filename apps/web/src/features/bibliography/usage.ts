/**
 * Finds citation uses in Typst sources: `@key`, `#cite(<key>)`, `cite(<key>)`, `cite(label("key"))`, `ref(<key>)`.
 * Comments and raw text are blanked out first (offsets preserved), so commented-out citations do not count.
 * Pure; works on plain strings.
 */
import type { TextEdit } from "./bibtex";

export type UseKind = "ref" | "cite" | "cite-label";

export interface CitationUse {
  key: string;
  path: string;
  kind: UseKind;
  /** Range of the key text itself. */
  from: number;
  to: number;
  /** Range of the whole citation syntax (`@key`, `<key>`, `"key"`). */
  syntaxFrom: number;
  syntaxTo: number;
  /** 1-based */
  line: number;
  column: number;
}

/** Comments and raw blocks replaced by spaces (newlines kept), so regexes see only live markup and code. */
export function maskTypst(src: string): string {
  const out = src.split("");
  const blank = (a: number, b: number) => { for (let k = a; k < b; k++) if (out[k] !== "\n" && out[k] !== "\r") out[k] = " "; };
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i]!;
    if (c === "\\") { i += 2; continue; }
    if (c === "/" && src[i + 1] === "/") {
      // `//` inside a URL (markup links run until whitespace) is not a comment
      const word = /\S*$/.exec(src.slice(Math.max(0, i - 2048), i))![0];
      if (/https?:(\/\/\S*)?$/.test(word)) { i += 2; continue; }
      const end = src.indexOf("\n", i);
      const stop = end < 0 ? n : end;
      blank(i, stop);
      i = stop;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      let depth = 0, j = i;
      while (j < n) {
        if (src[j] === "/" && src[j + 1] === "*") { depth++; j += 2; continue; }
        if (src[j] === "*" && src[j + 1] === "/") { depth--; j += 2; if (depth === 0) break; continue; }
        j++;
      }
      blank(i, j);
      i = j;
      continue;
    }
    if (c === "`") {
      let run = 0;
      while (src[i + run] === "`") run++;
      if (run === 2) { i += 2; continue; }
      const fence = "`".repeat(run);
      const end = src.indexOf(fence, i + run);
      const stop = end < 0 ? n : end + run;
      blank(i, stop);
      i = stop;
      continue;
    }
    i++;
  }
  return out.join("");
}

const LABEL_CHARS = "[\\p{L}\\p{N}_:.\\-]";
const REF = new RegExp(`(?<![\\p{L}\\p{N}_\\\\])@([\\p{L}\\p{N}_]${LABEL_CHARS}*)`, "gu");
const CITE = /\b(cite|ref)\(\s*<([^>\s]+)>/g;
const CITE_LABEL = /\bcite\(\s*label\(\s*"((?:[^"\\]|\\.)*)"\s*\)/g;

/** Valid inside `@…` and `<…>` (no trailing `.` or `:`). */
export const isLabelLiteral = (k: string) => new RegExp(`^[\\p{L}\\p{N}_]${LABEL_CHARS}*$`, "u").test(k) && !/[.:]$/.test(k);

function lineStarts(src: string): number[] {
  const out = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === "\n") out.push(i + 1);
  return out;
}

function locate(starts: number[], pos: number): { line: number; column: number } {
  let lo = 0, hi = starts.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid]! <= pos) lo = mid; else hi = mid - 1; }
  return { line: lo + 1, column: pos - starts[lo]! + 1 };
}

export function findCitations(path: string, src: string): CitationUse[] {
  const masked = maskTypst(src);
  const starts = lineStarts(src);
  const out: CitationUse[] = [];
  const push = (key: string, kind: UseKind, from: number, syntaxFrom: number, syntaxTo: number) => {
    out.push({ key, path, kind, from, to: from + key.length, syntaxFrom, syntaxTo, ...locate(starts, syntaxFrom) });
  };
  for (const m of masked.matchAll(REF)) {
    const key = m[1]!.replace(/[.:]+$/, "");
    const at = m.index!;
    push(key, "ref", at + 1, at, at + 1 + key.length);
  }
  for (const m of masked.matchAll(CITE)) {
    const lt = m.index! + m[0].lastIndexOf("<");
    push(m[2]!, "cite", lt + 1, lt, lt + m[2]!.length + 2);
  }
  for (const m of masked.matchAll(CITE_LABEL)) {
    const q = m.index! + m[0].indexOf('"');
    const key = m[1]!.replace(/\\(.)/g, "$1");
    out.push({ key, path, kind: "cite-label", from: q + 1, to: q + 1 + m[1]!.length, syntaxFrom: q, syntaxTo: q + m[1]!.length + 2, ...locate(starts, q) });
  }
  return out.sort((a, b) => a.from - b.from);
}

export const hasBibliographyCall = (src: string) => /\bbibliography\(/.test(maskTypst(src));

/** Edits (per file) that point every use of `oldKey` at `newKey`, switching syntax when the new key is not a label literal. */
export function renameCitationEdits(uses: CitationUse[], oldKey: string, newKey: string): Map<string, TextEdit[]> {
  const byPath = new Map<string, TextEdit[]>();
  const literal = isLabelLiteral(newKey);
  const str = `"${newKey.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  for (const u of uses) {
    if (u.key !== oldKey) continue;
    let e: TextEdit;
    if (u.kind === "cite-label") e = { from: u.from, to: u.to, insert: str.slice(1, -1) };
    else if (literal) e = { from: u.from, to: u.to, insert: newKey };
    else if (u.kind === "ref") e = { from: u.syntaxFrom, to: u.syntaxTo, insert: `#cite(label(${str}))` };
    else e = { from: u.syntaxFrom, to: u.syntaxTo, insert: `label(${str})` };
    const list = byPath.get(u.path) ?? [];
    list.push(e);
    byPath.set(u.path, list);
  }
  return byPath;
}

/** How to cite `key` at a point: `@key` in markup, `cite(<key>)` in code, `label("…")` forms for unusual keys. */
export function citationSource(key: string, mode: "markup" | "math" | "code", form: "ref" | "cite" = "ref"): string {
  const lit = isLabelLiteral(key);
  const target = lit ? `<${key}>` : `label("${key.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}")`;
  if (mode === "code") return `cite(${target})`;
  if (form === "ref" && lit) return `@${key}`;
  return `#cite(${target})`;
}
