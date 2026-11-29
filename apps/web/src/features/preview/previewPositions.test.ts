import { describe, expect, it } from "vitest";
import { locateViewport, scrollTopFor } from "./previewPositions";

const tops = [28, 800, 1572, 2344]; // four pages, 28px gap above the first
describe("preview viewport anchors", () => {
  it("names the page at the top of the viewport and the offset into it, in points", () => {
    expect(locateViewport(0, tops, 1, 28)).toEqual({ page: 1, offsetPt: -28 });
    expect(locateViewport(1000, tops, 2, 28)).toEqual({ page: 2, offsetPt: 100 });
    expect(locateViewport(1560, tops, 1, 28)).toEqual({ page: 3, offsetPt: -12 });
    expect(locateViewport(0, [], 1, 28)).toBeNull();
  });
  it("round-trips across a zoom change: the same page and offset land at the new scale", () => {
    const here = locateViewport(1000, tops, 2, 28)!;
    // zoomed so the layout is twice as tall
    const tops2 = tops.map((t) => 28 + (t - 28) * 2);
    expect(scrollTopFor(here, tops2, 4)).toBe(tops2[1]! + 100 * 4);
  });
  it("clamps to the pages that exist", () => {
    expect(scrollTopFor({ page: 9, offsetPt: 0 }, tops, 1)).toBe(2344);
    expect(scrollTopFor({ page: 1, offsetPt: -50 }, tops, 1)).toBe(0);
    expect(scrollTopFor({ page: 1, offsetPt: 0 }, [], 1)).toBeNull();
  });
});
