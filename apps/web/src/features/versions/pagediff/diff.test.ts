import { describe, expect, test } from "vitest";
import { diffRasters, mergeBoxes, nextChange, pageStatus, type Raster } from "./diff";

function raster(width: number, height: number, fill = 255): Raster {
  const data = new Uint8ClampedArray(width * height * 4).fill(fill);
  return { width, height, data };
}
function paint(r: Raster, x0: number, y0: number, w: number, h: number, v = 0) {
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) { const i = (y * r.width + x) * 4; r.data[i] = r.data[i + 1] = r.data[i + 2] = v; r.data[i + 3] = 255; }
}
const opts = { tolerance: 40, cell: 4, gap: 2 };

describe("diffRasters", () => {
  test("identical pages have no change", () => {
    const a = raster(20, 20), b = raster(20, 20);
    paint(a, 2, 2, 5, 5); paint(b, 2, 2, 5, 5);
    expect(diffRasters(a, b, opts)).toMatchObject({ changedPixels: 0, ratio: 0, boxes: [] });
  });

  test("small antialiasing differences stay below the tolerance", () => {
    const a = raster(10, 10), b = raster(10, 10);
    paint(a, 0, 0, 10, 10, 120); paint(b, 0, 0, 10, 10, 140);
    expect(diffRasters(a, b, opts).changedPixels).toBe(0);
  });

  test("transparent equals white", () => {
    const a = raster(4, 4, 0), b = raster(4, 4);
    expect(diffRasters(a, b, opts).changedPixels).toBe(0);
  });

  test("counts changed pixels and boxes the region on the cell grid", () => {
    const a = raster(40, 40), b = raster(40, 40);
    paint(b, 9, 9, 3, 3);
    const r = diffRasters(a, b, opts);
    expect(r.changedPixels).toBe(9);
    expect(r.ratio).toBeCloseTo(9 / 1600);
    expect(r.boxes).toEqual([{ x: 8, y: 8, w: 4, h: 4 }]);
  });

  test("separate regions stay separate, sorted top to bottom", () => {
    const a = raster(40, 40), b = raster(40, 40);
    paint(b, 30, 30, 2, 2); paint(b, 1, 1, 2, 2);
    expect(diffRasters(a, b, opts).boxes).toEqual([{ x: 0, y: 0, w: 4, h: 4 }, { x: 28, y: 28, w: 4, h: 4 }]);
  });

  test("different page sizes: the extra area counts as changed", () => {
    const r = diffRasters(raster(10, 10), raster(10, 20), opts);
    expect(r).toMatchObject({ width: 10, height: 20, changedPixels: 100, ratio: 0.5 });
    expect(r.boxes).toEqual([{ x: 0, y: 8, w: 10, h: 12 }]);
  });

  test("missing page is fully changed", () => {
    expect(diffRasters(null, raster(5, 5), opts)).toMatchObject({ ratio: 1, boxes: [{ x: 0, y: 0, w: 5, h: 5 }] });
  });
});

describe("mergeBoxes", () => {
  test("merges overlapping and near boxes transitively", () => {
    expect(mergeBoxes([{ x: 0, y: 0, w: 5, h: 5 }, { x: 20, y: 0, w: 5, h: 5 }, { x: 6, y: 0, w: 13, h: 2 }], 1)).toEqual([{ x: 0, y: 0, w: 25, h: 5 }]);
  });
  test("keeps distant boxes", () => {
    expect(mergeBoxes([{ x: 0, y: 50, w: 5, h: 5 }, { x: 0, y: 0, w: 5, h: 5 }], 3)).toEqual([{ x: 0, y: 0, w: 5, h: 5 }, { x: 0, y: 50, w: 5, h: 5 }]);
  });
});

describe("page status + navigation", () => {
  test("status", () => {
    expect(pageStatus(true, false, 1)).toBe("removed");
    expect(pageStatus(false, true, 1)).toBe("added");
    expect(pageStatus(true, true, 0)).toBe("same");
    expect(pageStatus(true, true, 0.01)).toBe("changed");
    // a single changed digit on an A4 page (~30 px of 893 x 1263) still counts
    expect(pageStatus(true, true, 30 / (893 * 1263))).toBe("changed");
  });
  test("next/previous change wraps and skips unchanged pages", () => {
    const s = ["same", "changed", "same", "added"] as const;
    expect(nextChange([...s], 1, 1)).toBe(3);
    expect(nextChange([...s], 3, 1)).toBe(1);
    expect(nextChange([...s], 1, -1)).toBe(3);
    expect(nextChange(["same", "same"], 0, 1)).toBeNull();
  });
});
