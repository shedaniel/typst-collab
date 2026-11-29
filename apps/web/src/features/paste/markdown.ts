import { escapeInline, str } from "./escape";

/**
 * Markdown (CommonMark + GFM tables/strikethrough/task lists) → Typst markup. Line based, deliberately conservative:
 * code (fenced or indented) is kept verbatim, inline code stays raw, everything else is escaped so it reads literally.
 */

/** Signals that a plain-text paste is Markdown (and not Typst or code). */
export function looksLikeMarkdown(text: string): boolean {
  const t = text.trim();
  if (t.length < 4 || t.length > 200_000) return false;
  // Typst itself: function calls, set/show rules, `= Heading`, labels, `$…$` math
  if (/(^|\n)\s*#(set|show|let|import|include|[a-z][\w-]*[([])/.test(t) || /(^|\n)=+ \S/.test(t)) return false;
  // source code
  if (/(^|\n)\s*(import .+ from |const |let |var |function |def |class |public |#include|package |fn |use )/.test(t) && !/(^|\n)#{1,6} /.test(t)) return false;
  let score = 0;
  if (/(^|\n)#{1,6} \S/.test(t)) score += 2;
  if (/\*\*[^*\n]+\*\*|__[^_\n]+__/.test(t)) score += 1;
  if (/\[[^\]\n]+\]\((https?:\/\/|\.{0,2}\/|#)[^)\s]*\)/.test(t)) score += 2;
  if (/(^|\n)```/.test(t)) score += 2;
  if ((t.match(/(^|\n)\s*[-*] \S/g) ?? []).length >= 2) score += 1;
  if ((t.match(/(^|\n)\s*\d+\. \S/g) ?? []).length >= 2) score += 1;
  if (/(^|\n)> \S/.test(t)) score += 1;
  if (/(^|\n)\|.*\|\s*\n\|?\s*:?-{3,}/.test(t)) score += 2;
  if (/(^|\n)- \[[ xX]\] /.test(t)) score += 1;
  if (/~~[^~\n]+~~/.test(t)) score += 1;
  return score >= 2;
}

/** Inline Markdown → Typst for one line of text. */
export function mdInline(s: string): string {
  const out: string[] = [];
  let i = 0;
  let text = "";
  const flush = () => { if (text) { out.push(escapeInline(text)); text = ""; } };
  while (i < s.length) {
    const rest = s.slice(i);
    let m: RegExpExecArray | null;
    if ((m = /^(`+)([\s\S]*?[^`])\1(?!`)/.exec(rest))) { flush(); const code = m[2]!.replace(/^ (.*) $/, "$1"); out.push(code.includes("`") ? `#raw(${str(code)})` : `\`${code}\``); i += m[0].length; continue; }
    if ((m = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/.exec(rest))) { flush(); out.push(`#link(${str(m[2]!)})[${escapeInline(m[1] || "image")}]`); /* images are not uploaded: keep a link */ i += m[0].length; continue; }
    if ((m = /^\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/.exec(rest))) { flush(); const href = m[2]!; const label = mdInline(m[1]!); out.push(href.startsWith("#") ? `#link(<${href.slice(1)}>)[${label}]` : `#link(${str(href)})[${label}]`); i += m[0].length; continue; }
    if ((m = /^<(https?:\/\/[^>\s]+)>/.exec(rest))) { flush(); out.push(m[1]!); i += m[0].length; continue; }
    if ((m = /^(\*\*|__)(?=\S)([\s\S]*?\S)\1/.exec(rest))) { flush(); out.push(wrapMark("*", "strong", mdInline(m[2]!), out, s, i + m[0].length)); i += m[0].length; continue; }
    if ((m = /^(\*|_)(?=\S)([\s\S]*?\S)\1(?!\w)/.exec(rest)) && (m[1] === "*" || !/\w$/.test(text))) { flush(); out.push(wrapMark("_", "emph", mdInline(m[2]!), out, s, i + m[0].length)); i += m[0].length; continue; }
    if ((m = /^~~(?=\S)([\s\S]*?\S)~~/.exec(rest))) { flush(); out.push(`#strike[${mdInline(m[1]!)}]`); i += m[0].length; continue; }
    if ((m = /^https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"]/.exec(rest)) && !/\w$/.test(text)) { flush(); out.push(m[0]); i += m[0].length; continue; }
    if (rest[0] === "\\" && /[\\`*_{}[\]()#+\-.!|~<>]/.test(rest[1] ?? "")) { text += rest[1]; i += 2; continue; }
    text += rest[0];
    i++;
  }
  flush();
  return out.join("");
}

/** `*x*` only works at word boundaries in Typst; glued to a letter use #strong[...] / #emph[...]. */
function wrapMark(mark: string, fn: string, inner: string, out: string[], s: string, end: number) {
  const prev = out[out.length - 1] ?? "";
  const glued = /\w$/.test(prev) || /^\w/.test(s.slice(end));
  return glued ? `#${fn}[${inner}]` : `${mark}${inner}${mark}`;
}

const splitRow = (line: string) => line.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));

/** Markdown → Typst. */
export function markdownToTypst(md: string): string {
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    let m: RegExpExecArray | null;
    // fenced code: verbatim (Typst raw blocks use the same syntax)
    if ((m = /^(\s*)(`{3,}|~{3,})\s*([\w+-]*).*$/.exec(line))) {
      const fence = m[2]!, body: string[] = [];
      let j = i + 1;
      while (j < lines.length && !lines[j]!.trim().startsWith(fence)) body.push(lines[j++]!);
      const tick = "`".repeat(Math.max(3, fence.startsWith("`") ? fence.length : 3, ...body.map((b) => (/`{3,}/.exec(b)?.[0].length ?? 0) + 1)));
      out.push(`${tick}${m[3] ?? ""}`, ...body, tick);
      i = j;
      continue;
    }
    // GFM table
    if (/^\s*\|?.*\|.*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(lines[i + 1]!)) {
      const head = splitRow(line);
      const aligns = splitRow(lines[i + 1]!).map((c) => (/^:-+:$/.test(c) ? "center" : /-+:$/.test(c) ? "right" : /^:-+/.test(c) ? "left" : "auto"));
      const rows: string[][] = [];
      let j = i + 2;
      while (j < lines.length && /\|/.test(lines[j]!) && lines[j]!.trim()) rows.push(splitRow(lines[j++]!));
      const cols = head.length;
      const cells = (r: string[]) => Array.from({ length: cols }, (_, k) => `[${mdInline(r[k] ?? "")}]`).join(", ");
      const opts = [`  columns: ${cols},`];
      if (aligns.some((a) => a !== "auto")) opts.push(`  align: (${aligns.slice(0, cols).map((a) => a).join(", ")}),`);
      out.push(`#table(\n${opts.join("\n")}\n  table.header(${cells(head)}),\n${rows.map((r) => `  ${cells(r)},`).join("\n")}\n)`);
      i = j - 1;
      continue;
    }
    if ((m = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line))) { out.push(`${"=".repeat(m[1]!.length)} ${mdInline(m[2]!)}`); continue; }
    // setext headings
    if (line.trim() && i + 1 < lines.length && /^(=+|-+)\s*$/.test(lines[i + 1]!) && !/^\s*([-*+]|\d+\.)\s/.test(line)) {
      out.push(`${lines[i + 1]!.startsWith("=") ? "=" : "=="} ${mdInline(line.trim())}`);
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push("#line(length: 100%)"); continue; }
    if ((m = /^(\s*)[-*+]\s+\[([ xX])\]\s+(.*)$/.exec(line))) { out.push(`${indent(m[1]!)}- ${m[2] === " " ? "☐" : "☒"} ${mdInline(m[3]!)}`); continue; }
    if ((m = /^(\s*)[-*+]\s+(.*)$/.exec(line))) { out.push(`${indent(m[1]!)}- ${mdInline(m[2]!)}`); continue; }
    if ((m = /^(\s*)(\d+)[.)]\s+(.*)$/.exec(line))) { out.push(`${indent(m[1]!)}${m[2]}. ${mdInline(m[3]!)}`); continue; }
    if (/^\s*>/.test(line)) {
      const q: string[] = [];
      let j = i;
      while (j < lines.length && /^\s*>/.test(lines[j]!)) q.push(lines[j++]!.replace(/^\s*> ?/, ""));
      out.push(`#quote(block: true)[\n  ${markdownToTypst(q.join("\n")).replace(/\n/g, "\n  ")}\n]`);
      i = j - 1;
      continue;
    }
    // hard line break: two trailing spaces or a backslash
    const hard = / {2,}$|\\$/.test(line) && i + 1 < lines.length && lines[i + 1]!.trim();
    const body = mdInline(line.replace(/ {2,}$|\\$/, "").trimStart());
    out.push(line.trim() ? (hard ? `${body} \\` : escapeLineStart(body)) : "");
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Markdown list indentation (2–4 spaces per level) → Typst's 2 spaces. */
const indent = (ws: string) => "  ".repeat(Math.floor(ws.replace(/\t/g, "    ").length / 2));

const escapeLineStart = (s: string) => s.replace(/^([=+\-/]|\d+\.)(?=\s)/, "\\$1");
