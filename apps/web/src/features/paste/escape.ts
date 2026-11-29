/** Escaping plain text so it reads literally in Typst markup. */

/** Characters with markup meaning anywhere in a line. */
const INLINE = /[\\#$*_@<`[\]~]/g;

/** Escape one line of text (no newlines) for markup. `lineStart` also guards headings / list markers / term lists. */
export function escapeInline(s: string, lineStart = false): string {
  let out = s.replace(INLINE, (c) => `\\${c}`).replace(/\/(?=[/*])/g, "\\/");
  if (lineStart) out = out.replace(/^(\s*)([=+\-/]|\d+\.)(?=\s|$)/, "$1\\$2");
  return out;
}

/** Escape a block of text, line by line. */
export const escapeText = (s: string) => s.split("\n").map((l) => escapeInline(l, true)).join("\n");

/** A string literal for Typst code. */
export const str = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`;

/** Raw inline code with enough backticks; Typst raw cannot contain its own fence, so fall back to #raw("…"). */
export function inlineRaw(code: string): string {
  if (!code.includes("`")) return `\`${code}\``;
  return `#raw(${str(code)})`;
}

/** Fenced raw block with a fence longer than any backtick run inside. */
export function rawBlock(code: string, lang = ""): string {
  const longest = Math.max(2, ...[...code.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = "`".repeat(longest + 1);
  return `${fence}${lang}\n${code.replace(/\n$/, "")}\n${fence}`;
}
