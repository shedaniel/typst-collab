import type { RulerUnit } from "../tools";

/** pt per unit */
export const PT_PER: Record<RulerUnit, number> = { pt: 1, mm: 72 / 25.4, in: 72 };

/** Format a length in pt as the chosen unit, with a precision that suits it. */
export function formatLength(pt: number, unit: RulerUnit): string {
  const v = pt / PT_PER[unit];
  return `${v.toFixed(unit === "in" ? 2 : 1)} ${unit}`;
}

/** Candidate minor steps (in units) and how many minors make a labelled major. */
const SCALES: Record<RulerUnit, [number, number][]> = {
  mm: [[1, 10], [2, 5], [5, 2], [10, 5], [20, 5], [50, 2]],
  pt: [[2, 5], [5, 2], [10, 5], [20, 5], [50, 2], [100, 5]],
  in: [[1 / 16, 16], [1 / 8, 8], [1 / 4, 4], [1 / 2, 2], [1, 1]],
};

export interface Tick { at: number; major: boolean; label: string | null }

/**
 * Ticks along an edge of `lengthPt`, spaced so minor ticks are at least `minGapPx` apart at the current zoom.
 * Positions are in pt; majors carry their label (in units).
 */
export function rulerTicks(lengthPt: number, unit: RulerUnit, pxPerPt: number, minGapPx = 6): Tick[] {
  const per = PT_PER[unit];
  const [minor, every] = SCALES[unit].find(([m]) => m * per * pxPerPt >= minGapPx) ?? SCALES[unit][SCALES[unit].length - 1]!;
  const out: Tick[] = [];
  const n = Math.floor(lengthPt / (minor * per) + 1e-9);
  for (let i = 0; i <= n; i++) {
    const major = i % every === 0;
    const value = i * minor;
    out.push({ at: value * per, major, label: major && i > 0 ? String(Math.round(value * 1000) / 1000) : null });
  }
  return out;
}

/** Lines of an 8pt baseline grid (pt), from the top of the page. */
export function baselineGrid(heightPt: number, step = 8): number[] {
  const out: number[] = [];
  for (let y = step; y < heightPt; y += step) out.push(y);
  return out;
}
