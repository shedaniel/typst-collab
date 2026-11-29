import { describe, expect, test } from "vitest";
import { clampZoom, MAX_ZOOM, MIN_ZOOM, pinch, stepZoom, wheelFactor } from "./zoom";

describe("zoom math", () => {
  test("clamps", () => {
    expect(clampZoom(100)).toBe(MAX_ZOOM);
    expect(clampZoom(0)).toBe(MIN_ZOOM);
    expect(clampZoom(Number.NaN)).toBe(1);
  });
  test("wheel: pinch deltas are gentle, notches are capped, sign is right", () => {
    expect(wheelFactor(-4)).toBeGreaterThan(1);
    expect(wheelFactor(4)).toBeLessThan(1);
    expect(wheelFactor(-4)).toBeLessThan(1.05);
    expect(wheelFactor(-100)).toBeCloseTo(wheelFactor(-24));
    expect(wheelFactor(-3, 1)).toBeCloseTo(wheelFactor(-24));
    expect(wheelFactor(10) * wheelFactor(-10)).toBeCloseTo(1);
  });
  test("steps", () => {
    expect(stepZoom(1, 1)).toBe(1.25);
    expect(stepZoom(1.1, -1)).toBe(1);
    expect(stepZoom(4, 1)).toBe(4);
  });
  test("pinch", () => {
    expect(pinch({ clientX: 0, clientY: 0 }, { clientX: 30, clientY: 40 })).toEqual({ dist: 50, x: 15, y: 20 });
  });
});
