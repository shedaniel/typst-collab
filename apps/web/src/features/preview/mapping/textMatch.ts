/*
 * Text-matching fallback for source <-> preview mapping, used when the exact (language-server) mapping is not
 * available. Everything here is pure.
 */

/** Lowercase letters/digits with every other run collapsed to one space. */
export const norm = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** `norm` that remembers, for every output character, the source offset it came from. */
export function normalizeWithMap(src: string): { text: string; map: number[] } {
  let text = "";
  const map: number[] = [];
  let gap = false;
  for (let i = 0; i < src.length; ) {
    const cp = src.codePointAt(i)!;
    const ch = String.fromCodePoint(cp);
    if (/[\p{L}\p{N}]/u.test(ch)) {
      if (gap && text) { text += " "; map.push(i); }
      gap = false;
      const low = ch.toLowerCase();
      for (let k = 0; k < low.length; k++) { text += low[k]; map.push(i); }
    } else gap = true;
    i += ch.length;
  }
  return { text, map };
}

/** A clicked piece of rendered text with its neighbourhood on the same line (closest first). */
export interface ClickedText { word: string; before: string; after: string }

/**
 * Where in `src` is the clicked word? Tries the longest context first (before + word + after), then shorter ones.
 * Strict: the first context that occurs at all must occur exactly once, otherwise the answer is "ambiguous" (a shorter
 * context can only be more ambiguous). Returns a source offset range, "ambiguous", or null when nothing matches.
 */
export function findClicked(src: string, clicked: ClickedText, normalized = normalizeWithMap(src)): { from: number; to: number } | "ambiguous" | null {
  const word = norm(clicked.word);
  if (!word) return null;
  const before = norm(clicked.before).split(" ").filter(Boolean), after = norm(clicked.after).split(" ").filter(Boolean);
  const tries: [string[], string[]][] = [[before.slice(-6), after.slice(0, 6)], [before.slice(-2), after.slice(0, 2)], [before.slice(-1), after.slice(0, 1)], [before.slice(-1), []], [[], after.slice(0, 1)], [[], []]];
  const { text, map } = normalized;
  const seen = new Set<string>();
  for (const [b, a] of tries) {
    const pre = b.length ? b.join(" ") + " " : "";
    const needle = pre + word + (a.length ? " " + a.join(" ") : "");
    if (seen.has(needle)) continue;
    seen.add(needle);
    const at = indexOfWord(text, needle);
    if (at < 0) continue;
    if (indexOfWord(text, needle, at + 1) >= 0) return "ambiguous";
    const start = at + pre.length, end = start + word.length - 1;
    return { from: map[start]!, to: map[end]! + 1 };
  }
  return null;
}

/** indexOf on whole words of a normalised text. */
export function indexOfWord(text: string, needle: string, from = 0): number {
  for (let at = text.indexOf(needle, from); at >= 0; at = text.indexOf(needle, at + 1)) {
    if ((at === 0 || text[at - 1] === " ") && (at + needle.length === text.length || text[at + needle.length] === " ")) return at;
  }
  return -1;
}

/** 1-based line and column of an offset. */
export function lineCol(src: string, offset: number): { line: number; column: number } {
  let line = 1, last = -1;
  for (let i = src.indexOf("\n"); i >= 0 && i < offset; i = src.indexOf("\n", i + 1)) { line++; last = i; }
  return { line, column: offset - last };
}

/** Offset of a 0-based line/character. */
export function offsetOf(src: string, line: number, character: number): number {
  let at = 0;
  for (let l = 0; l < line; l++) { const nl = src.indexOf("\n", at); if (nl < 0) return src.length; at = nl + 1; }
  const end = src.indexOf("\n", at);
  return Math.min(at + character, end < 0 ? src.length : end);
}

/** The word around an offset (letters, digits, marks, apostrophes); empty range when there is none. */
export function wordAt(src: string, offset: number): { from: number; to: number } {
  const isWord = (ch: string | undefined) => !!ch && /[\p{L}\p{N}\p{M}'’_-]/u.test(ch);
  let from = offset, to = offset;
  while (from > 0 && isWord(src[from - 1])) from--;
  while (to < src.length && isWord(src[to])) to++;
  return { from, to };
}

/** Searchable text of one rendered page: normalised words and the vertical position (pt) where each span starts. */
export interface PageText { text: string; spans: { start: number; y: number }[] }

export function buildPageText(spans: { text: string; x: number; y: number }[]): PageText {
  const sorted = [...spans].sort((a, b) => a.y - b.y || a.x - b.x);
  let text = "";
  const out: PageText["spans"] = [];
  for (const sp of sorted) {
    const t = norm(sp.text);
    if (!t) continue;
    out.push({ start: text.length, y: sp.y });
    text += t + " ";
  }
  return { text, spans: out };
}

/** y (pt) of the span containing text offset `at`. */
export function yAt(page: PageText, at: number): number {
  let y = page.spans[0]?.y ?? 0;
  for (const sp of page.spans) { if (sp.start <= at) y = sp.y; else break; }
  return y;
}
