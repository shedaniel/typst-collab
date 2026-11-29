import { splitLines } from "./excerpt";

export const READ_MAX_BYTES = 200_000;
export const READ_MAX_LINE = 20_000;

export interface ReadOptions {
  startLine?: number;
  endLine?: number;
  lineNumbers?: boolean;
  startColumn?: number;
  endColumn?: number;
  maxLineLength?: number;
  maxBytes?: number;
}

/**
 * read_file output. Lines are never shortened silently: by default whole lines are returned; anything cut by the per-line limit
 * (`maxLineLength`, default 20,000 chars) or the total cap (~200 KB) is listed in `[cut] …` notes at the end, each with the exact
 * parameters that return the missing part. Without ranges / line numbers / cuts the exact file text is returned unchanged.
 */
export function formatRead(path: string, text: string, o: ReadOptions): string {
  const lines = splitLines(text);
  const total = lines.length;
  const ranged = o.startLine !== undefined || o.endLine !== undefined;
  const columns = o.startColumn !== undefined || o.endColumn !== undefined;
  const from = o.startLine ?? 1;
  const to = Math.min(o.endLine ?? total, total);
  if (from > total) throw new RangeError(`"${path}" has only ${total} line${total === 1 ? "" : "s"}.`);
  if (o.endLine !== undefined && o.endLine < from) throw new RangeError("endLine must be >= startLine.");
  const maxBytes = o.maxBytes ?? READ_MAX_BYTES;
  const maxLine = Math.min(o.maxLineLength ?? READ_MAX_LINE, maxBytes - 100);
  const width = String(to).length;
  const out: string[] = [];
  const notes: string[] = [];
  let bytes = 0;
  let last = from - 1;
  for (let n = from; n <= to; n++) {
    const full = lines[n - 1]!;
    const c0 = Math.max(1, o.startColumn ?? 1);
    let s = columns ? full.slice(c0 - 1, o.endColumn ?? full.length) : full;
    if (s.length > maxLine) {
      notes.push(`line ${n} has ${full.length} characters; shown columns ${c0}-${c0 + maxLine - 1}. Rest: startLine=${n}, endLine=${n}, startColumn=${c0 + maxLine}`);
      s = s.slice(0, maxLine);
    }
    const row = o.lineNumbers ? `${String(n).padStart(width)} | ${s}` : s;
    if (out.length > 0 && bytes + row.length + 1 > maxBytes) {
      notes.push(`output capped at ~${Math.round(maxBytes / 1000)} KB: returned lines ${from}-${n - 1} of ${total}. Continue with startLine=${n}`);
      break;
    }
    out.push(row);
    bytes += row.length + 1;
    last = n;
  }
  if (!ranged && !o.lineNumbers && !columns && notes.length === 0) return text;
  const colNote = columns ? `, columns ${o.startColumn ?? 1}-${o.endColumn ?? "end"}` : "";
  const head = `${path} lines ${from}-${last} of ${total}${colNote}`;
  return `${head}\n${out.join("\n")}${notes.length ? `\n\n${notes.map((x) => `[cut] ${x}`).join("\n")}` : ""}`;
}
