/**
 * Pure model of the preview's page layout (pt sizes -> px offsets), mirroring `.pv__pages` in preview.css: a centred
 * flex column (or, in spread mode, a two-column centred grid) with `PAD` around and `GAP` between the pages.
 *
 * Used to PREDICT where a zoom commit will put things while a pinch / Ctrl+wheel gesture is still only a compositor
 * transform, so the transform can already show the clamped, re-centred end state and the commit does not snap.
 * The commit itself always reads the real DOM offsets; this model only has to be close.
 */

export const PAD = 28;
export const GAP = 18;

export interface PageSize { w: number; h: number }
export interface Box { left: number; top: number; width: number; height: number }
export interface LayoutModel { boxes: Box[]; width: number; height: number }

/** Page boxes (px, relative to the scroller's content origin) at `scale` px/pt in a scroller whose content box is `clientW` wide. */
export function modelLayout(sizes: readonly PageSize[], scale: number, spread: boolean, clientW: number): LayoutModel {
  const boxes: Box[] = [];
  if (!sizes.length) return { boxes, width: Math.max(clientW, 2 * PAD), height: 2 * PAD };
  if (!spread) {
    const maxW = Math.max(...sizes.map((s) => s.w)) * scale;
    const width = Math.max(clientW, maxW + 2 * PAD);
    let top = PAD;
    for (const s of sizes) {
      const w = s.w * scale, h = s.h * scale;
      boxes.push({ left: (width - w) / 2, top, width: w, height: h });
      top += h + GAP;
    }
    return { boxes, width, height: top - GAP + PAD };
  }
  // two max-content columns centred in the box, rows as tall as their taller page
  const col = [0, 0];
  sizes.forEach((s, i) => { col[i % 2] = Math.max(col[i % 2]!, s.w * scale); });
  const grid = col[0]! + GAP + col[1]!;
  const width = Math.max(clientW, grid + 2 * PAD);
  const start = (width - grid) / 2;
  let top = PAD;
  for (let i = 0; i < sizes.length; i += 2) {
    const row = sizes.slice(i, i + 2);
    const rowH = Math.max(...row.map((s) => s.h)) * scale;
    row.forEach((s, k) => boxes.push({ left: start + (k ? col[0]! + GAP : 0), top, width: s.w * scale, height: s.h * scale }));
    top += rowH + GAP;
  }
  return { boxes, width, height: top - GAP + PAD };
}

export interface LiveInput {
  sizes: readonly PageSize[];
  spread: boolean;
  /** committed layout scale (px/pt), the real page offsets at that scale, and the scroll position the transform is relative to */
  s0: number;
  left0: readonly number[];
  top0: readonly number[];
  scroll0: { x: number; y: number };
  /** scroller content box */
  view: { w: number; h: number };
  /** the target scale and the pointer position inside the scroller's box (px) */
  s1: number;
  point: { x: number; y: number };
  /** the transform currently on screen (identity for the first step of a gesture) */
  prev: { r: number; tx: number; ty: number };
}

export interface LiveOutput {
  /** transform to apply to the pages container (origin 0 0): `translate(tx, ty) scale(r)` */
  r: number;
  tx: number;
  ty: number;
  /** the document point (0-based page, pt from the page's top-left) that stays under the pointer */
  anchor: { page: number; x: number; y: number };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The page nearest to a point in content coordinates (committed layout), by L1 distance to its box; ties keep the first. */
export function nearestPage(sizes: readonly PageSize[], s0: number, left: readonly number[], top: readonly number[], x: number, y: number): number {
  let best = 0, bestD = Infinity;
  for (let i = 0; i < sizes.length; i++) {
    const l = left[i]!, t = top[i]!, r = l + sizes[i]!.w * s0, b = t + sizes[i]!.h * s0;
    const d = Math.max(l - x, 0, x - r) + Math.max(t - y, 0, y - b);
    if (d < bestD) { bestD = d; best = i; }
    if (d === 0) break;
  }
  return best;
}

/**
 * One step of a live zoom gesture. Re-anchors on the document point currently under the pointer (as the screen shows
 * it, i.e. through the transform of the previous step), then builds the transform that will show that point at the
 * position the committed layout at `s1` would scroll it to (clamped to the scrollable range, pages re-centred).
 */
export function liveTransform(inp: LiveInput): LiveOutput {
  const { sizes, s0, s1, scroll0, point, prev } = inp;
  const r = s1 / s0;
  // content point under the pointer as displayed -> committed content coordinates
  const ux = (point.x + scroll0.x - prev.tx) / prev.r, uy = (point.y + scroll0.y - prev.ty) / prev.r;
  const i = nearestPage(sizes, s0, inp.left0, inp.top0, ux, uy);
  const ax = (ux - inp.left0[i]!) / s0, ay = (uy - inp.top0[i]!) / s0;
  // where the commit would put that point
  const fin = modelLayout(sizes, s1, inp.spread, inp.view.w);
  const box = fin.boxes[i]!;
  const sx = clamp(box.left + ax * s1 - point.x, 0, Math.max(0, fin.width - inp.view.w));
  const sy = clamp(box.top + ay * s1 - point.y, 0, Math.max(0, fin.height - inp.view.h));
  const shownX = box.left + ax * s1 - sx, shownY = box.top + ay * s1 - sy;
  const cx = inp.left0[i]! + ax * s0, cy = inp.top0[i]! + ay * s0;
  return { r, tx: shownX + scroll0.x - r * cx, ty: shownY + scroll0.y - r * cy, anchor: { page: i, x: ax, y: ay } };
}

/** Scroll offsets that put `anchor` (pt) at `point` (px in the scroller's box) given the page's real offsets at `scale`. */
export function anchorScroll(anchor: { x: number; y: number }, left: number, top: number, scale: number, point: { x: number; y: number }) {
  return { left: Math.max(0, left + anchor.x * scale - point.x), top: Math.max(0, top + anchor.y * scale - point.y) };
}
