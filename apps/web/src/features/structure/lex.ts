/**
 * A tiny, forgiving Typst lexer that only finds the regions where markup rules do NOT apply: comments, raw text and
 * (single-line) strings. Good enough to keep headings, labels and TODO scanning out of code samples and comments;
 * it is not a parser.
 */
export interface Region { from: number; to: number; kind: "line-comment" | "block-comment" | "raw" | "string" }

export function lexRegions(text: string): Region[] {
  const out: Region[] = [];
  const n = text.length;
  let i = 0;
  while (i < n) {
    const c = text[i]!;
    if (c === "\\") { i += 2; continue; }
    if (c === "`") {
      let run = 1;
      while (text[i + run] === "`") run++;
      if (run === 2) { out.push({ from: i, to: i + 2, kind: "raw" }); i += 2; continue; }
      const fence = "`".repeat(run);
      let end = text.indexOf(fence, i + run);
      // a longer run of backticks inside does not close a shorter fence on its own, but this is close enough
      if (end < 0) end = n; else end += run;
      out.push({ from: i, to: end, kind: "raw" });
      i = end;
      continue;
    }
    if (c === "/" && text[i + 1] === "/" && text[i - 1] !== ":") {
      let end = text.indexOf("\n", i);
      if (end < 0) end = n;
      out.push({ from: i, to: end, kind: "line-comment" });
      i = end;
      continue;
    }
    if (c === "/" && text[i + 1] === "*") {
      let depth = 1, j = i + 2;
      while (j < n && depth > 0) {
        if (text[j] === "/" && text[j + 1] === "*") { depth++; j += 2; }
        else if (text[j] === "*" && text[j + 1] === "/") { depth--; j += 2; }
        else j++;
      }
      out.push({ from: i, to: j, kind: "block-comment" });
      i = j;
      continue;
    }
    if (c === '"') {
      // only strings that close on the same line: markup quotes are often unbalanced prose
      let j = i + 1;
      while (j < n && text[j] !== '"' && text[j] !== "\n") j += text[j] === "\\" ? 2 : 1;
      if (j < n && text[j] === '"') { out.push({ from: i, to: j + 1, kind: "string" }); i = j + 1; continue; }
    }
    i++;
  }
  return out;
}

/** Index lookup: is `pos` inside one of the (sorted, disjoint) regions? */
export function regionAt(regions: Region[], pos: number): Region | null {
  let lo = 0, hi = regions.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = regions[mid]!;
    if (pos < r.from) hi = mid - 1;
    else if (pos >= r.to) lo = mid + 1;
    else return r;
  }
  return null;
}

/** Copy of `text` with comments, raw text and strings blanked out (same length, newlines kept). */
export function maskRegions(text: string, regions: Region[], kinds: Region["kind"][] = ["line-comment", "block-comment", "raw", "string"]): string {
  let out = "";
  let at = 0;
  for (const r of regions) {
    if (!kinds.includes(r.kind)) continue;
    out += text.slice(at, r.from) + text.slice(r.from, r.to).replace(/[^\n]/g, " ");
    at = r.to;
  }
  return out + text.slice(at);
}
