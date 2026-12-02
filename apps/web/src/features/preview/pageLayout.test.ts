import { describe, expect, it } from "vitest";
import { anchorScroll, GAP, liveTransform, modelLayout, nearestPage, PAD } from "./pageLayout";

const A4 = { w: 595, h: 842 };

describe("modelLayout", () => {
  it("stacks pages in a centred column with padding and gaps", () => {
    const m = modelLayout([A4, A4], 1, false, 1000);
    expect(m.boxes[0]).toEqual({ left: (1000 - 595) / 2, top: PAD, width: 595, height: 842 });
    expect(m.boxes[1]!.top).toBe(PAD + 842 + GAP);
    expect(m.height).toBe(PAD * 2 + 842 * 2 + GAP);
    expect(m.width).toBe(1000);
  });

  it("grows past the viewport when the pages are wider than it", () => {
    const m = modelLayout([A4], 2, false, 800);
    expect(m.width).toBe(595 * 2 + PAD * 2);
    expect(m.boxes[0]!.left).toBe(PAD);
  });

  it("puts two pages per row in spread mode, rows as tall as the taller page", () => {
    const m = modelLayout([A4, { w: 595, h: 900 }, A4], 1, true, 1600);
    expect(m.boxes[1]!.left - m.boxes[0]!.left).toBe(595 + GAP);
    expect(m.boxes[2]!.top).toBe(PAD + 900 + GAP);
    expect(m.boxes[0]!.left).toBe((1600 - (595 * 2 + GAP)) / 2);
  });

  it("handles an empty document", () => {
    expect(modelLayout([], 1, false, 500).boxes).toEqual([]);
  });
});

describe("liveTransform", () => {
  const sizes = [A4, A4, A4];
  const base = modelLayout(sizes, 1, false, 1000);
  const input = (s1: number, point: { x: number; y: number }, scrollY = 0) => ({
    sizes, spread: false, s0: 1, left0: base.boxes.map((b) => b.left), top0: base.boxes.map((b) => b.top),
    scroll0: { x: 0, y: scrollY }, view: { w: 1000, h: 800 }, s1, point, prev: { r: 1, tx: 0, ty: 0 },
  });

  it("is the identity at the committed scale", () => {
    const t = liveTransform(input(1, { x: 500, y: 300 }));
    expect(t.r).toBe(1);
    expect(t.tx).toBeCloseTo(0);
    expect(t.ty).toBeCloseTo(0);
  });

  it("keeps the document point under the pointer when zooming in mid-document", () => {
    const point = { x: 520, y: 400 };
    const t = liveTransform(input(2, point, 600));
    // the anchored point, as the transform shows it, stays under the pointer
    const cx = base.boxes[t.anchor.page]!.left + t.anchor.x, cy = base.boxes[t.anchor.page]!.top + t.anchor.y;
    expect(t.r * cx + t.tx - 0).toBeCloseTo(point.x);
    expect(t.r * cy + t.ty - 600).toBeCloseTo(point.y);
  });

  it("shows the clamped end state at the top of the document (no negative scroll)", () => {
    const t = liveTransform(input(0.5, { x: 500, y: 30 }, 0));
    // zooming out at the very top: the commit would scroll to 0, so the first page stays at its padding
    const first = modelLayout(sizes, 0.5, false, 1000).boxes[0]!;
    expect(t.r * base.boxes[0]!.top + t.ty).toBeCloseTo(first.top);
  });
});

describe("nearestPage / anchorScroll", () => {
  it("picks the page whose box is closest", () => {
    const m = modelLayout([A4, A4], 1, false, 1000);
    const left = m.boxes.map((b) => b.left), top = m.boxes.map((b) => b.top);
    expect(nearestPage([A4, A4], 1, left, top, 500, 100)).toBe(0);
    expect(nearestPage([A4, A4], 1, left, top, 500, PAD + 842 + GAP + 10)).toBe(1);
    expect(nearestPage([A4, A4], 1, left, top, 500, PAD + 842 + 2)).toBe(0);
  });

  it("computes scroll offsets that put the anchor under the pointer", () => {
    expect(anchorScroll({ x: 10, y: 20 }, 100, 200, 2, { x: 50, y: 60 })).toEqual({ left: 70, top: 180 });
    expect(anchorScroll({ x: 0, y: 0 }, 10, 10, 1, { x: 500, y: 500 })).toEqual({ left: 0, top: 0 });
  });
});
