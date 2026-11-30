import { describe, expect, it } from "vitest";
import { breakdownOf, meterFor } from "./usage";

const GB = 1024 ** 3;
describe("the usage meter", () => {
  it.each([
    [0.5, "ok", false], [0.799, "ok", false], [0.8, "warn", true], [0.89, "warn", true], [0.9, "high", true], [0.99, "high", true], [1, "full", true], [1.09, "full", true], [1.1, "over", true], [3, "over", true],
  ])("at %d of the limit the tone is %s", (ratio, tone, hint) => {
    const m = meterFor(ratio * GB, GB);
    expect(m.tone).toBe(tone);
    expect(m.hint !== null).toBe(hint);
  });
  it("the bar never overflows but the percent tells the truth", () => {
    const m = meterFor(1.75 * GB, GB);
    expect(m.fraction).toBe(1); expect(m.percent).toBe(175); expect(m.hint).toMatch(/not being saved/);
    expect(meterFor(0.87 * GB, GB).percent).toBe(87);
  });
  it("says what 100 % means: uploads, imports, copies and new projects are paused", () => expect(meterFor(GB, GB).hint).toMatch(/uploads, imports, copies and new projects are paused/));
  it("no limit (admins, `0`, null): no bar, no warning", () => {
    for (const limit of [null, 0, undefined]) { const m = meterFor(5 * GB, limit); expect(m.unlimited).toBe(true); expect(m.tone).toBe("ok"); expect(m.hint).toBeNull(); expect(m.text).toBe("5.00 GB, no limit"); }
  });
  it("reads used and limit in words", () => expect(meterFor(412 * 1024 * 1024, GB).text).toBe("412.0 MB of 1.00 GB"));
});

describe("a project's storage breakdown", () => {
  it("shares add up and an empty project does not divide by zero", () => {
    const b = breakdownOf({ assetBytes: 800, textBytes: 100, versionBytes: 100, totalBytes: 1000 });
    expect(b.map((x) => x.part)).toEqual(["assets", "text", "versions"]);
    expect(b[0]!.share).toBeCloseTo(0.8); expect(b.reduce((n, x) => n + x.share, 0)).toBeCloseTo(1);
    expect(breakdownOf({ assetBytes: 0, textBytes: 0, versionBytes: 0, totalBytes: 0 }).every((x) => x.share === 0)).toBe(true);
  });
});
