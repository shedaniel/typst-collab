/*
 * Effective page margins. Typst does not export them, so the worker compiles a tiny probe document that includes the
 * real main file and, through a page foreground, records `page.margin` (as set for that page) via `metadata`. The raw
 * values are resolved here exactly like Typst does: `auto` = 2.5/21 of the shorter side, relative parts against the
 * page width (left/right) or height (top/bottom), inside/outside by binding and page parity.
 */

/** Path of the probe inside the compiler's VFS (never a project file: those cannot start with a dot-directory). */
export const PROBE_PATH = "/.typst-collab/probe.typ";
export const PROBE_LABEL = "__tc_page";

export function probeSource(main: string): string {
  return `#let __tc_enc(v) = if v == auto { "auto" } else if type(v) == ratio { (r: v / 100%, a: 0) } else if type(v) == relative { (r: v.ratio / 100%, a: v.length.to-absolute() / 1pt) } else if type(v) == length { (r: 0, a: v.to-absolute() / 1pt) } else { "auto" }
#set page(foreground: context {
  let m = page.margin
  let sides = if type(m) == dictionary { m.pairs().map(((k, v)) => (k, __tc_enc(v))).to-dict() } else { (rest: __tc_enc(m)) }
  [#metadata((p: here().page(), m: sides, b: repr(page.binding), lang: text.lang, dir: repr(text.dir))) <${PROBE_LABEL}>]
})
#include ${JSON.stringify("/" + main.replace(/^\/+/, ""))}
#context {
  let at(e) = { let l = e.location(); let p = l.position(); (p: p.page, y: p.y / 1pt) }
  [#metadata((outline: query(outline.entry).map(at), foot: query(footnote.entry).map(at), bib: query(bibliography).map(at))) <${PROBE_LABEL}>]
}
`;
}

type RawSide = "auto" | { r: number; a: number };
export interface RawPageGeometry { p: number; m: Partial<Record<string, RawSide>>; b: string; lang?: string; dir?: string }
export interface Margins { top: number; right: number; bottom: number; left: number }

const RTL = new Set(["ar", "dv", "fa", "he", "ks", "pa", "ps", "sd", "ug", "ur", "yi"]);

/** Margins in pt of a page of size `w` x `h` pt. */
export function resolveMargins(raw: RawPageGeometry, w: number, h: number): Margins {
  const auto = (2.5 / 21) * Math.min(w, h);
  const side = (v: RawSide | undefined, total: number) => (v === undefined || v === "auto" ? auto : v.r * total + v.a);
  const m = raw.m;
  const pick = (...keys: string[]) => { for (const k of keys) if (m[k] !== undefined) return m[k]; return undefined; };
  const rtl = raw.dir === "rtl" || (raw.dir !== "ltr" && RTL.has(raw.lang ?? ""));
  const binding = raw.b === "left" || raw.b === "right" ? raw.b : rtl ? "right" : "left";
  // Typst swaps inside/outside for left binding on even pages and for right binding on odd ones
  const odd = raw.p % 2 === 1;
  const insideIsLeft = (binding === "left") === odd;
  const inside = pick("inside"), outside = pick("outside");
  const left = (insideIsLeft ? inside : outside) ?? pick("left", "x", "rest");
  const right = (insideIsLeft ? outside : inside) ?? pick("right", "x", "rest");
  return {
    top: side(pick("top", "y", "rest"), h),
    bottom: side(pick("bottom", "y", "rest"), h),
    left: side(left, w),
    right: side(right, w),
  };
}

/** Where the document repeats or annotates body text: outline (TOC, list of figures…) entries, footnotes, bibliographies. */
export interface DocRegions { outline: { p: number; y: number }[]; foot: { p: number; y: number }[]; bib: { p: number; y: number }[] }

export function parseRegions(value: unknown): DocRegions | null {
  const v = (Array.isArray(value) ? value.find((x) => x && typeof x === "object" && "outline" in x) : null) as Partial<DocRegions> | null;
  const list = (x: unknown) => (Array.isArray(x) ? x.filter((e): e is { p: number; y: number } => !!e && typeof e.p === "number" && typeof e.y === "number") : []);
  return v && typeof v === "object" ? { outline: list(v.outline), foot: list(v.foot), bib: list(v.bib) } : null;
}

/** Parses the probe's query result; null when it is not what we expect. */
export function parseProbe(value: unknown): RawPageGeometry[] | null {
  if (!Array.isArray(value)) return null;
  const out: RawPageGeometry[] = [];
  for (const v of value) {
    if (v && typeof v === "object" && "outline" in v) continue; // the regions record shares the label
    if (!v || typeof v !== "object" || typeof (v as RawPageGeometry).p !== "number" || typeof (v as RawPageGeometry).m !== "object") return null;
    out.push(v as RawPageGeometry);
  }
  return out.sort((a, b) => a.p - b.p);
}
