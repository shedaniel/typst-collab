import { typstParser } from "codemirror-lang-typst/lezer";
import { extname, isTypstPath } from "@typst-collab/shared";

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
    return countRun(text, opts.cjk);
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

// Glob (appendix/<any depth>, *.bib, chapters/<one level>/draft.typ) to RegExp. A pattern without wildcards matches that exact path or folder.
export function globToRegExp(glob: string): RegExp {
  const g = glob.trim().replace(/^\/+/, "");
  if (!/[*?]/.test(g)) return new RegExp(`^${g.replace(/[.+^${}()|[\]\\]/g, "\\$&")}(/.*)?$`);
  let re = "";
  for (let i = 0; i < g.length; i++) {
    const c = g[i]!;
    if (c === "*") { if (g[i + 1] === "*") { re += ".*"; i++; if (g[i + 1] === "/") i++; } else re += "[^/]*"; }
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  // a bare `*.bib` should also match inside folders, like .gitignore
  return new RegExp(`^${g.includes("/") ? "" : "(?:.*/)?"}${re}$`);
}

export const isExcluded = (path: string, patterns: string[]) => patterns.some((p) => { try { return globToRegExp(p).test(path); } catch { return false; } });
