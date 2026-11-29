import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import { dictionaryFor } from "./languages";

export interface Token { from: number; to: number; word: string; lang: string | null; kind: "word" | "repeat" | "space" }
export interface ScanOptions { defaultLang: string; comments: boolean; writing: boolean; ignoreCaps: boolean; ignoreCamel: boolean }

interface Region { from: number; to: number; lang: string | null }

const LANG = /\blang\s*:\s*"([a-zA-Z-]+)"/;
const REGION = /\bregion\s*:\s*"([a-zA-Z]+)"/;
const WORDS = /[\p{L}\p{M}]+(?:['’-][\p{L}\p{M}]+)*/gu;
/** Every bundled dictionary is Latin-script. Words in any other script (CJK, Thai, Arabic, Cyrillic…) have nothing to be checked against. */
const LATIN_WORD = /^[\p{Script=Latin}\p{M}'’-]+$/u;
const isLetter = (c: string) => /\p{L}/u.test(c);

/**
 * Language regions from the source: `#set text(lang: "de")` applies until the end of its block (or the file),
 * `#text(lang: "fr")[...]` applies to its content block. Later, narrower regions win.
 */
function regions(state: EditorState): Region[] {
  const out: Region[] = [];
  const doc = state.doc;
  syntaxTree(state).iterate({
    enter(node) {
      if (node.name !== "SetRule" && node.name !== "FuncCall") return undefined;
      const head = state.sliceDoc(node.from, Math.min(node.to, node.from + 240));
      const m = node.name === "SetRule" ? /^set\s+text\s*\(([^)]*)\)/.exec(head) : /^text\s*\(([^)]*)\)/.exec(head);
      const lang = m && LANG.exec(m[1]!);
      if (!m || !lang) return undefined;
      const dict = dictionaryFor(lang[1]!, REGION.exec(m[1]!)?.[1]);
      if (node.name === "SetRule") {
        let end = doc.length;
        for (let p = node.node.parent; p; p = p.parent) if (p.name === "ContentBlock" || p.name === "CodeBlock") { end = p.to; break; }
        out.push({ from: node.to, to: end, lang: dict });
      } else {
        const block = node.node.getChild("Args")?.getChild("ContentBlock") ?? node.node.lastChild;
        if (block && block.name === "ContentBlock") out.push({ from: block.from, to: block.to, lang: dict });
      }
      return undefined;
    },
  });
  return out.sort((a, b) => a.from - b.from);
}

/** Prose tokens of a Typst document: only visible text, never code, math, raw, strings, labels, refs or links. */
export function scanProse(state: EditorState, opts: ScanOptions): Token[] {
  const doc = state.doc;
  const text = doc.toString();
  const mask = new Uint8Array(text.length);
  syntaxTree(state).iterate({
    enter(n) {
      if (n.name === "Text") { mask.fill(1, n.from, n.to); return false; }
      if (opts.comments && (n.name === "LineComment" || n.name === "BlockComment")) {
        const skip = n.name === "LineComment" ? 2 : 2;
        mask.fill(1, n.from + skip, Math.max(n.from + skip, n.to - (n.name === "BlockComment" ? 2 : 0)));
        return false;
      }
      if (n.name === "Raw" || n.name === "Equation" || n.name === "Label" || n.name === "Ref" || n.name === "Link") return false;
      return undefined;
    },
  });
  // Typst splits "don't" around a smart-quote node; stitch contractions back together
  for (let i = 1; i < text.length - 1; i++) {
    const c = text[i]!;
    if ((c === "'" || c === "’") && mask[i - 1] && mask[i + 1] && isLetter(text[i - 1]!) && isLetter(text[i + 1]!)) mask[i] = 1;
  }

  const regs = regions(state);
  const langAt = (pos: number): string | null => {
    let found: string | null | undefined;
    for (const r of regs) { if (r.from > pos) break; if (pos < r.to) found = r.lang; }
    return found === undefined ? opts.defaultLang : found;
  };

  const tokens: Token[] = [];
  let prev: Token | null = null;
  for (let i = 0; i < text.length;) {
    if (!mask[i]) { i++; continue; }
    let j = i;
    while (j < text.length && mask[j]) j++;
    const run = text.slice(i, j);
    WORDS.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = WORDS.exec(run))) {
      const from = i + m.index, to = from + m[0].length;
      const before = text[from - 1] ?? "", after = text[to] ?? "";
      const word = m[0].replace(/’/g, "'");
      const lang = langAt(from);
      if (!lang) { prev = null; continue; }
      // glued to an address, path, number, identifier or escape: not prose
      if (/[@/\\#<_\d]/.test(before) || /[@/\\_\d]/.test(after) || (after === "." && isLetter(text[to + 1] ?? "")) || (before === "." && isLetter(text[from - 2] ?? ""))) { prev = null; continue; }
      if (word.length < 2 || word.length > 40 || !LATIN_WORD.test(word)) { prev = null; continue; }
      if (opts.ignoreCaps && word === word.toUpperCase() && word !== word.toLowerCase()) { prev = null; continue; }
      if (opts.ignoreCamel && /\p{Ll}\p{Lu}/u.test(word)) { prev = null; continue; }
      const tok: Token = { from, to, word, lang, kind: "word" };
      if (opts.writing && prev && prev.lang === lang && prev.word.toLowerCase() === word.toLowerCase() && text.slice(prev.to, from) === " ") tokens.push({ ...tok, kind: "repeat" });
      tokens.push(tok);
      prev = tok;
    }
    i = j;
  }
  if (opts.writing) {
    // Typst keeps whitespace out of Text nodes, so look for runs of spaces with prose on both sides of the same line
    const dbl = / {2,}/g;
    let d: RegExpExecArray | null;
    while ((d = dbl.exec(text))) {
      const end = d.index + d[0].length;
      if (d.index > 0 && end < text.length && mask[d.index - 1] && mask[end] && text[d.index - 1] !== "\n") tokens.push({ from: d.index + 1, to: end, word: d[0], lang: null, kind: "space" });
    }
  }
  return tokens;
}
