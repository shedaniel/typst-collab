/** Pure pixel-diff logic for rendered pages (runs in the diff worker; unit-tested). */

export interface Raster { width: number; height: number; /** RGBA, row-major */ data: Uint8ClampedArray }
export interface Box { x: number; y: number; w: number; h: number }

export interface DiffOptions {
  /** max per-channel difference still treated as equal (antialiasing, subpixel shifts) */
  tolerance: number;
  /** side of the square cells changed pixels are grouped into, in px */
  cell: number;
  /** boxes closer than this many px are merged */
  gap: number;
}

export interface DiffResult {
  /** size of the compared canvas: the union of both pages (top-left aligned) */
  width: number;
  height: number;
  changedPixels: number;
  /** changedPixels / (width * height) */
  ratio: number;
  /** changed regions in px of the union canvas, merged and sorted top-to-bottom */
  boxes: Box[];
}

export const DEFAULT_DIFF: DiffOptions = { tolerance: 40, cell: 8, gap: 12 };

const WHITE = 255;

/** Pixel value at (x, y) or white outside the raster (pages are white paper). */
function differs(a: Raster, b: Raster, x: number, y: number, tol: number): boolean {
  const inA = x < a.width && y < a.height, inB = x < b.width && y < b.height;
  if (!inA || !inB) return true; // area only one page has counts as changed
  const i = (y * a.width + x) * 4, j = (y * b.width + x) * 4;
  const da = a.data, db = b.data;
  // composite onto white so transparent and white compare equal
  for (let c = 0; c < 3; c++) {
    const va = WHITE - ((WHITE - da[i + c]!) * da[i + 3]!) / 255;
    const vb = WHITE - ((WHITE - db[j + c]!) * db[j + 3]!) / 255;
    if (Math.abs(va - vb) > tol) return true;
  }
  return false;
}

/** Compare two page rasters. Either may be missing (added/removed page): then everything counts as changed. */
export function diffRasters(a: Raster | null, b: Raster | null, opts: DiffOptions = DEFAULT_DIFF): DiffResult {
  const width = Math.max(a?.width ?? 0, b?.width ?? 0), height = Math.max(a?.height ?? 0, b?.height ?? 0);
  if (!width || !height) return { width, height, changedPixels: 0, ratio: 0, boxes: [] };
  if (!a || !b) return { width, height, changedPixels: width * height, ratio: 1, boxes: [{ x: 0, y: 0, w: width, h: height }] };
  const { tolerance, cell } = opts;
  const cols = Math.ceil(width / cell), rows = Math.ceil(height / cell);
  const cells = new Uint8Array(cols * rows);
  let changed = 0;
  for (let y = 0; y < height; y++) {
    const row = Math.floor(y / cell) * cols;
    for (let x = 0; x < width; x++) {
      if (differs(a, b, x, y, tolerance)) { changed++; cells[row + Math.floor(x / cell)] = 1; }
    }
  }
  const boxes: Box[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (!cells[r * cols + c]) continue;
      // extend a horizontal run of changed cells into one box
      let e = c;
      while (e + 1 < cols && cells[r * cols + e + 1]) e++;
      const x = c * cell, y = r * cell;
      boxes.push({ x, y, w: Math.min(width, (e + 1) * cell) - x, h: Math.min(height, y + cell) - y });
      c = e;
    }
  }
  return { width, height, changedPixels: changed, ratio: changed / (width * height), boxes: mergeBoxes(boxes, opts.gap) };
}

const near = (a: Box, b: Box, gap: number) =>
  a.x <= b.x + b.w + gap && b.x <= a.x + a.w + gap && a.y <= b.y + b.h + gap && b.y <= a.y + a.h + gap;

const union = (a: Box, b: Box): Box => {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
};

/** Merge overlapping or nearly touching boxes until none are within `gap` of each other; sorted by y, then x. */
export function mergeBoxes(input: Box[], gap = 0): Box[] {
  let boxes = input.map((b) => ({ ...b }));
  for (let merged = true; merged;) {
    merged = false;
    const out: Box[] = [];
    for (const b of boxes) {
      let cur = b;
      for (let i = 0; i < out.length; i++) {
        if (near(out[i]!, cur, gap)) { cur = union(out[i]!, cur); out.splice(i, 1); i = -1; merged = true; }
      }
      out.push(cur);
    }
    boxes = out;
  }
  return boxes.sort((p, q) => p.y - q.y || p.x - q.x);
}

export type PageStatus = "same" | "changed" | "added" | "removed";

/**
 * Classify a page pair: `minRatio` hides sub-noise differences. Both sides come from the same renderer at the same scale
 * and antialiasing is already absorbed by the per-pixel tolerance, so the floor is tiny: one changed digit of 9pt text
 * on an A4 page at 1.5 px/pt is only ~20-40 pixels (≈ 3e-5 of the page), which a higher floor would report as "same".
 */
export function pageStatus(hasA: boolean, hasB: boolean, ratio: number, minRatio = 0.000005): PageStatus {
  if (hasA && !hasB) return "removed";
  if (!hasA && hasB) return "added";
  return ratio > minRatio ? "changed" : "same";
}

/** Next/previous index with a change, wrapping around; null when nothing changed. */
export function nextChange(statuses: PageStatus[], from: number, dir: 1 | -1): number | null {
  const n = statuses.length;
  for (let k = 1; k <= n; k++) {
    const i = (((from + dir * k) % n) + n) % n;
    if (statuses[i] !== "same") return i;
  }
  return null;
}
