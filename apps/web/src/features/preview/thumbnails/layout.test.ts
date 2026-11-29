import { describe, expect, test } from "vitest";
import { thumbLayout, visibleRange } from "./layout";

describe("thumbnail layout", () => {
  const sizes = Array.from({ length: 100 }, (_, i) => (i === 3 ? { w: 842, h: 595 } : { w: 595, h: 842 }));
  const l = thumbLayout(sizes, 100, 10, 16);
  test("heights follow the aspect ratio, landscape pages are shorter", () => {
    expect(l.heights[0]).toBe(Math.round(842 / 595 * 100) + 16);
    expect(l.heights[3]).toBeLessThan(l.heights[0]!);
    expect(l.tops[1]).toBe(10 + l.heights[0]! + 10);
  });
  test("only the items near the viewport are rendered", () => {
    const [a, b] = visibleRange(l, 5000, 600, 200);
    expect(a).toBeGreaterThan(20);
    expect(b - a).toBeLessThan(10);
    expect(visibleRange(l, 0, 600, 0)[0]).toBe(0);
    expect(visibleRange(thumbLayout([], 100, 10, 16), 0, 600, 0)).toEqual([0, -1]);
  });
});
