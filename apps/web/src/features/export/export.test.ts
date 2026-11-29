import { describe, expect, test } from "vitest";
import { closedRanges, parsePageRange, rangeSlug } from "./pageRange";
import { requiresTags, standardInfo, tagState } from "./standards";
import { exportFileName, safeName } from "./exportActions";

describe("parsePageRange", () => {
  test("empty means all pages", () => {
    expect(parsePageRange("  ")).toEqual({ ok: true, empty: true });
  });
  test("normalizes and expands", () => {
    const r = parsePageRange(" 1 - 3, 5 ,8-", 10);
    expect(r.ok && !r.empty && r.normalized).toBe("1-3,5,8-");
    expect(r.ok && !r.empty && r.pages).toEqual([1, 2, 3, 5, 8, 9, 10]);
  });
  test("dedupes overlaps", () => {
    const r = parsePageRange("2-4,3,1-2", 5);
    expect(r.ok && !r.empty && r.pages).toEqual([1, 2, 3, 4]);
  });
  test("pages unknown: syntax only, no expansion", () => {
    const r = parsePageRange("40-", 0);
    expect(r.ok && !r.empty && r.pages).toBeNull();
  });
  test.each([
    ["0", "start at 1"], ["3-1", "backwards"], ["a", "not a page"], ["1,,2", "empty entry"], ["-3", "not a page"], ["1-2-3", "not a page"],
  ])("rejects %s", (input, msg) => {
    const r = parsePageRange(input, 10);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain(msg);
  });
  test("checks against the page count", () => {
    const r = parsePageRange("2-12", 7);
    expect(!r.ok && r.error).toContain("7 pages");
    expect(parsePageRange("9-", 7).ok).toBe(false);
    expect(parsePageRange("2", 1).ok).toBe(false);
  });
});

describe("closedRanges / rangeSlug", () => {
  test("compacts runs", () => {
    expect(closedRanges([9, 1, 2, 3, 5, 8, 2])).toBe("1-3,5,8-9");
    expect(closedRanges([])).toBe("");
  });
  test("slug", () => {
    expect(rangeSlug("1-3,5")).toBe("pages-1-3_5");
    expect(rangeSlug("8-,2")).toBe("pages-8-end_2");
  });
});

describe("tagState", () => {
  const base = { standard: null, hasRange: false, wantTagged: true, supportsTags: true };
  test("default: user choice, tagged is Typst's default", () => {
    expect(tagState(base)).toMatchObject({ checked: true, disabled: false, param: undefined, conflict: null });
    expect(tagState({ ...base, wantTagged: false })).toMatchObject({ checked: false, param: false });
  });
  test("page range locks tags off", () => {
    expect(tagState({ ...base, hasRange: true })).toMatchObject({ checked: false, disabled: true, param: undefined, conflict: null });
  });
  test("tag-only standards force tags and conflict with a range", () => {
    expect(tagState({ ...base, standard: "ua-1", wantTagged: false })).toMatchObject({ checked: true, disabled: true, param: undefined, conflict: null });
    expect(tagState({ ...base, standard: "a-2a", hasRange: true }).conflict).toContain("PDF/A-2a");
    expect(tagState({ ...base, standard: "a-2b", hasRange: true }).conflict).toBeNull();
  });
  test("requiresTags", () => {
    expect(["ua-1", "a-1a", "a-2a", "a-3a"].every(requiresTags)).toBe(true);
    expect(["a-2b", "a-4", "1.7", null].some(requiresTags)).toBe(false);
  });
  test("labels for unknown standards", () => {
    expect(standardInfo("a-2b").label).toBe("PDF/A-2b");
    expect(standardInfo("a-5").label).toBe("PDF/A-5");
    expect(standardInfo("2.1")).toMatchObject({ label: "PDF 2.1", group: "pdf" });
  });
});

describe("file names", () => {
  test("sanitizes", () => {
    expect(safeName("  ../My: Thesis?  ")).toBe("My- Thesis");
    expect(safeName("a/b\\c")).toBe("a-b-c");
    expect(safeName("...")).toBe("document");
    expect(exportFileName("Report", "zip", "png-pages-1-3")).toBe("Report-png-pages-1-3.zip");
  });
});
