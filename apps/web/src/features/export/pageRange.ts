/** Page ranges as Typst takes them: "1-3, 5, 8-" (1-based; a trailing "-" means "to the end"). */

export interface PageRangePart { from: number; to: number | null }

export type PageRangeResult =
  | { ok: true; empty: true }
  | { ok: true; empty: false; parts: PageRangePart[]; /** canonical form, e.g. "1-3,5,8-" */ normalized: string; /** expanded page numbers when the page count is known */ pages: number[] | null }
  | { ok: false; error: string };

const PART = /^(\d+)(?:(-)(\d*))?$/;
const MAX_PARTS = 100;

/**
 * Parse and validate a page range. `pageCount` (0 = unknown) enables checks against the document and expands
 * open-ended parts. Whitespace is ignored; an empty string means "all pages".
 */
export function parsePageRange(input: string, pageCount = 0): PageRangeResult {
  const raw = input.trim();
  if (!raw) return { ok: true, empty: true };
  if (raw.length > 400) return { ok: false, error: "That range is too long." };
  const tokens = raw.split(",").map((t) => t.replace(/\s+/g, ""));
  if (tokens.some((t) => !t)) return { ok: false, error: "Remove the empty entry between commas." };
  if (tokens.length > MAX_PARTS) return { ok: false, error: `Use at most ${MAX_PARTS} ranges.` };
  const parts: PageRangePart[] = [];
  for (const t of tokens) {
    const m = PART.exec(t);
    if (!m) return { ok: false, error: `“${t}” is not a page or range. Use e.g. 1-3, 5, 8-` };
    const from = Number(m[1]);
    const to = m[2] ? (m[3] ? Number(m[3]) : null) : from;
    if (from < 1) return { ok: false, error: "Pages start at 1." };
    if (to !== null && to < from) return { ok: false, error: `“${t}” runs backwards; write ${to}-${from}.` };
    if (pageCount > 0) {
      if (from > pageCount) return { ok: false, error: pageCount === 1 ? `The document has only 1 page.` : `Page ${from} doesn’t exist; the document has ${pageCount} pages.` };
      if (to !== null && to > pageCount) return { ok: false, error: `Page ${to} doesn’t exist; the document has ${pageCount} pages.` };
    }
    parts.push({ from, to });
  }
  const normalized = parts.map((p) => (p.to === p.from ? `${p.from}` : `${p.from}-${p.to ?? ""}`)).join(",");
  return { ok: true, empty: false, parts, normalized, pages: pageCount > 0 ? expand(parts, pageCount) : null };
}

/** Sorted, de-duplicated page numbers (open ends run to `pageCount`). */
export function expand(parts: PageRangePart[], pageCount: number): number[] {
  const set = new Set<number>();
  for (const p of parts) for (let i = p.from; i <= Math.min(p.to ?? pageCount, pageCount); i++) set.add(i);
  return [...set].sort((a, b) => a - b);
}

/** Compact closed ranges for a list of pages: [1,2,3,5,8,9] -> "1-3,5,8-9" (PNG/SVG exports need closed ranges). */
export function closedRanges(pages: number[]): string {
  const out: string[] = [];
  const sorted = [...new Set(pages)].sort((a, b) => a - b);
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i]!;
    let end = start;
    while (sorted[i + 1] === end + 1) end = sorted[++i]!;
    out.push(start === end ? `${start}` : `${start}-${end}`);
  }
  return out.join(",");
}

/** Short label for filenames: "1-3,5" -> "pages-1-3_5". */
export const rangeSlug = (normalized: string) => `pages-${normalized.split(",").map((p) => p.replace(/-$/, "-end")).join("_")}`;
