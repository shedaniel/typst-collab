import { describe, expect, test } from "vitest";
import { buildPageText, findClicked, indexOfWord, lineCol, normalizeWithMap, offsetOf, wordAt, yAt } from "./textMatch";

describe("normalizeWithMap", () => {
  test("maps normalised characters back to source offsets", () => {
    const { text, map } = normalizeWithMap("Some *bold* Text");
    expect(text).toBe("some bold text");
    expect(map[5]).toBe(6); // "b"
    expect(map[10]).toBe(12); // "t"
  });
});

describe("findClicked", () => {
  const src = "= Results\n\nThe results are good.\n\nWe discuss the results below and the results above.\n";
  test("repeated word: the neighbours on the rendered line pick the occurrence", () => {
    const r = findClicked(src, { word: "results", before: "We discuss the", after: "below and" });
    expect(r).not.toBe("ambiguous");
    const hit = r as { from: number; to: number };
    expect(src.slice(hit.from, hit.to)).toBe("results");
    expect(hit.from).toBe(src.indexOf("results below"));
  });
  test("markup between words does not matter", () => {
    const hit = findClicked("Some *bold* text here", { word: "bold", before: "Some", after: "text" }) as { from: number; to: number };
    expect(hit.from).toBe(6);
  });
  test("a bare repeated word with no distinguishing context is ambiguous", () => {
    expect(findClicked(src, { word: "results", before: "", after: "" })).toBe("ambiguous");
    expect(findClicked(src, { word: "the", before: "", after: "results" })).toBe("ambiguous");
  });
  test("whole words only", () => {
    expect(indexOfWord("cat concatenate", "cat", 1)).toBe(-1);
    expect(findClicked("concatenate and cat", { word: "cat", before: "", after: "" })).toMatchObject({ from: 16 });
  });
  test("not there", () => {
    expect(findClicked(src, { word: "zebra", before: "", after: "" })).toBeNull();
  });
});

describe("positions", () => {
  test("lineCol / offsetOf / wordAt", () => {
    const s = "ab\ncd ef\n";
    expect(lineCol(s, 4)).toEqual({ line: 2, column: 2 });
    expect(offsetOf(s, 1, 3)).toBe(6);
    expect(offsetOf(s, 1, 99)).toBe(8);
    expect(wordAt(s, 7)).toEqual({ from: 6, to: 8 });
  });
  test("page text index", () => {
    const pt = buildPageText([{ text: "World", x: 50, y: 10 }, { text: "Hello", x: 10, y: 10 }, { text: "Next line", x: 10, y: 30 }]);
    expect(pt.text).toBe("hello world next line ");
    expect(yAt(pt, pt.text.indexOf("next"))).toBe(30);
  });
});
