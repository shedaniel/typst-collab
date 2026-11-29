/** Vertical layout of the thumbnail strip (pure): item tops for given page sizes, and which items are in view. */

export interface ThumbLayout { tops: number[]; heights: number[]; total: number }

export function thumbLayout(sizes: readonly { w: number; h: number }[], width: number, gap: number, labelHeight: number): ThumbLayout {
  const tops: number[] = [], heights: number[] = [];
  let y = gap;
  for (const s of sizes) {
    const h = Math.round((s.h / Math.max(1, s.w)) * width) + labelHeight;
    tops.push(y); heights.push(h);
    y += h + gap;
  }
  return { tops, heights, total: y };
}

/** Indices of items intersecting [scrollTop - overscan, scrollTop + viewport + overscan]. */
export function visibleRange(l: ThumbLayout, scrollTop: number, viewport: number, overscan: number): [number, number] {
  const lo = scrollTop - overscan, hi = scrollTop + viewport + overscan;
  let a = 0, b = l.tops.length - 1;
  while (a < l.tops.length && l.tops[a]! + l.heights[a]! < lo) a++;
  while (b >= 0 && l.tops[b]! > hi) b--;
  return [a, b];
}
