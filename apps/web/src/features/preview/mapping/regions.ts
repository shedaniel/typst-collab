import type { DocRegions, Margins } from "../overlays/geometry";
import type { DocPoint } from "./lspJump";

/*
 * Strict rules for automatic source -> preview following: a target must lie in the body text of a page. Outline
 * output (table of contents, lists of figures/tables), running headers/footers (the page margins), footnote areas
 * (unless the caret is in a footnote) and bibliographies repeat or annotate body text and are never targets.
 */

export interface PageBox { w: number; h: number; margins?: Margins | null }
export interface RegionContext { pages: PageBox[]; regions: DocRegions | null; inFootnote: boolean }

/** How far above an outline entry's top / below the last one an outline block reaches (pt). */
const OUTLINE_PAD_TOP = 6, OUTLINE_PAD_BOTTOM = 18;
/** If a non-exact target is further than this many pages from the last one, it is ignored. */
export const MAX_HEURISTIC_JUMP = 3;
/** Text matching needs at least this many normalised characters to be trusted at all. */
export const MIN_MATCH_CHARS = 12;

function band(list: { p: number; y: number }[], page: number): [number, number] | null {
  let lo = Infinity, hi = -Infinity;
  for (const e of list) if (e.p === page) { lo = Math.min(lo, e.y); hi = Math.max(hi, e.y); }
  return lo === Infinity ? null : [lo, hi];
}

export function isExcluded(pt: DocPoint, ctx: RegionContext): boolean {
  const box = ctx.pages[pt.page - 1];
  if (!box) return true;
  if (box.margins && (pt.y < box.margins.top - 0.5 || pt.y > box.h - box.margins.bottom + 0.5)) return true; // header / footer / page number
  const r = ctx.regions;
  if (!r) return false;
  const toc = band(r.outline, pt.page);
  if (toc && pt.y >= toc[0] - OUTLINE_PAD_TOP && pt.y <= toc[1] + OUTLINE_PAD_BOTTOM) return true;
  const foot = band(r.foot, pt.page);
  if (foot && !ctx.inFootnote && pt.y >= foot[0] - OUTLINE_PAD_TOP) return true;
  if (foot && ctx.inFootnote && pt.y < foot[0] - OUTLINE_PAD_TOP) return true; // caret in a footnote: only the note itself
  const bib = band(r.bib, pt.page);
  if (bib && pt.y >= bib[0]) return true;
  return false;
}

/**
 * Choose where to go among candidate rendered positions, or null to stay put. Exact candidates (Typst's own mapping)
 * may be anywhere; the nearest to the last target (else the current page) wins. Heuristic candidates must be unique,
 * or the nearest to the last target, and never more than MAX_HEURISTIC_JUMP pages away from it.
 */
export function pickTarget(points: DocPoint[], ctx: RegionContext, opts: { exact: boolean; last: DocPoint | null; currentPage: number }): DocPoint | null {
  const ok = points.filter((p) => !isExcluded(p, ctx));
  if (!ok.length) return null;
  const ref = opts.last ?? { page: opts.currentPage, x: 0, y: 0 };
  const dist = (p: DocPoint) => Math.abs(p.page - ref.page) * 1e5 + Math.abs(p.y - ref.y);
  const best = ok.reduce((a, b) => (dist(b) < dist(a) ? b : a));
  if (opts.exact) return best;
  if (ok.length > 1 && !opts.last) return null; // ambiguous and nothing to anchor on
  if (opts.last && Math.abs(best.page - opts.last.page) > MAX_HEURISTIC_JUMP) return null;
  return best;
}

/** Same target as before (so there is nothing to do)? */
export const sameTarget = (a: DocPoint | null, b: DocPoint | null) => !!a && !!b && a.page === b.page && Math.abs(a.y - b.y) < 2;
