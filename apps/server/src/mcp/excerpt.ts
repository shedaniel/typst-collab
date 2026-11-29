/** Pure text helpers for tool output: source excerpts and "did you mean" candidates for failed edits. */

const MAX_LINE_CHARS = 200;

/** Excerpts in hints/results are shortened, visibly: the marker says how much was cut (read_file returns full lines). */
const clip = (s: string) => (s.length > MAX_LINE_CHARS ? `${s.slice(0, MAX_LINE_CHARS)}… [+${s.length - MAX_LINE_CHARS} chars cut; read_file shows the full line]` : s);

export const splitLines = (text: string): string[] => text.split(/\r\n|\n|\r/);

/** `  12 | text` rows for 1-based lines `from..to` (clamped). */
export function numbered(lines: string[], from: number, to: number): string {
  const first = Math.max(1, from);
  const last = Math.min(lines.length, to);
  const width = String(last).length;
  const rows: string[] = [];
  for (let n = first; n <= last; n++) rows.push(`${String(n).padStart(width)} | ${clip(lines[n - 1]!)}`);
  return rows.join("\n");
}

/** Lines `line-context .. line+context` with a caret marker under `column..endColumn` on the main line (1-based). */
export function sourceExcerpt(text: string, line: number, column: number, endColumn?: number, context = 1): string {
  const lines = splitLines(text);
  if (line < 1 || line > lines.length) return "";
  const width = String(Math.min(lines.length, line + context)).length;
  const out: string[] = [];
  for (let n = Math.max(1, line - context); n <= Math.min(lines.length, line + context); n++) {
    out.push(`${String(n).padStart(width)} | ${clip(lines[n - 1]!)}`);
    if (n === line && lines[n - 1]!.length <= MAX_LINE_CHARS) {
      const len = Math.max(1, (endColumn ?? column + 1) - column);
      out.push(`${" ".repeat(width)} | ${" ".repeat(Math.max(0, column - 1))}${"^".repeat(len)}`);
    }
  }
  return out.join("\n");
}

/** 1-based line number of a character offset. */
export function lineOf(text: string, offset: number): number {
  let line = 1;
  for (let i = text.indexOf("\n"); i !== -1 && i < offset; i = text.indexOf("\n", i + 1)) line++;
  return line;
}

export function occurrences(text: string, needle: string): number[] {
  if (needle === "") return [];
  const at: number[] = [];
  for (let i = text.indexOf(needle); i !== -1; i = text.indexOf(needle, i + needle.length)) at.push(i);
  return at;
}

function levenshteinRatio(a: string, b: string): number {
  if (a === b) return 1;
  if (!a || !b) return 0;
  const x = a.slice(0, 120);
  const y = b.slice(0, 120);
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const cur = [i];
    for (let j = 1; j <= y.length; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (x[i - 1] === y[j - 1] ? 0 : 1));
    prev = cur;
  }
  return 1 - prev[y.length]! / Math.max(x.length, y.length);
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * Explain why `oldText` was not found in `text`: whitespace/line-ending differences when those are the only
 * problem, otherwise the most similar lines. Returns a short multi-line hint.
 */
export function explainMissingText(text: string, oldText: string): string {
  const lines = splitLines(text);
  const needleLines = splitLines(oldText).filter((l) => l.trim() !== "");
  if (needleLines.length === 0) return "oldText is empty or whitespace only.";

  if (text.includes("\r\n") && !oldText.includes("\r") && text.replace(/\r\n/g, "\n").includes(oldText)) {
    return "The file uses CRLF line endings; retry with oldText lines separated by \\r\\n.";
  }

  // Same content modulo whitespace? Find the line window whose squashed text equals the squashed needle.
  const wanted = squash(oldText);
  const span = splitLines(oldText).length;
  for (let start = 0; start + span <= lines.length + 1; start++) {
    for (const len of [span, span + 1, span - 1]) {
      if (len < 1 || start + len > lines.length) continue;
      if (squash(lines.slice(start, start + len).join("\n")) === wanted) {
        return `The same text exists at lines ${start + 1}-${start + len} but whitespace differs (indentation, trailing spaces or line breaks). Actual text:\n${numbered(lines, start + 1, start + len)}`;
      }
    }
  }

  const probe = needleLines[0]!.trim();
  const scored = lines
    .map((l, i) => ({ line: i + 1, score: levenshteinRatio(probe, l.trim()) }))
    .filter((c) => c.score >= 0.5)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
  if (scored.length === 0) return `No line resembles the first line of oldText (${JSON.stringify(clip(probe))}). Re-read the file with read_file before editing.`;
  const shown = scored.map((c) => `Closest match near line ${c.line}:\n${numbered(lines, c.line - 1, c.line + 1)}`);
  return shown.join("\n");
}

/** Describe where an ambiguous `oldText` occurs so the caller can add context. */
export function describeOccurrences(text: string, offsets: number[], limit = 5): string {
  const lines = splitLines(text);
  const shown = offsets.slice(0, limit).map((o) => {
    const n = lineOf(text, o);
    return `line ${n}: ${clip((lines[n - 1] ?? "").trim())}`;
  });
  return `${offsets.length} matches (${shown.join("; ")}${offsets.length > limit ? "; …" : ""})`;
}
