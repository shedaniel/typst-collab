import { describe, expect, test } from "vitest";
import { baselineGrid, formatLength, rulerTicks } from "./ruler";

describe("ruler", () => {
  test("mm ticks at 100% zoom: 1 mm minor is ~3.8 px, so 2 mm minors with labelled centimetres", () => {
    const t = rulerTicks(595.28, "mm", 96 / 72);
    expect(t[1]!.at).toBeCloseTo(2 * 72 / 25.4);
    const majors = t.filter((x) => x.major && x.label);
    expect(majors[0]!.label).toBe("10");
    expect(t.at(-1)!.at).toBeLessThanOrEqual(595.28);
  });
  test("zoomed in: 1 mm minors", () => {
    expect(rulerTicks(100, "mm", 4)[1]!.at).toBeCloseTo(72 / 25.4);
  });
  test("inches and points", () => {
    const inch = rulerTicks(612, "in", 96 / 72);
    expect(inch.filter((t) => t.label).map((t) => t.label)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"]);
    expect(rulerTicks(100, "pt", 1)[1]!.at).toBe(10);
  });
  test("format", () => {
    expect(formatLength(72, "in")).toBe("1.00 in");
    expect(formatLength(72, "mm")).toBe("25.4 mm");
    expect(formatLength(12.34, "pt")).toBe("12.3 pt");
  });
  test("baseline grid", () => {
    expect(baselineGrid(33)).toEqual([8, 16, 24, 32]);
  });
});
