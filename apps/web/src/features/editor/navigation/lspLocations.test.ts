import { describe, expect, it } from "vitest";
import { normalizeLocations } from "./lspLocations";

// recorded from tinymist 0.15 for `@yao2023react` and `@sec:intro`
const BIB_LINK = [{ originSelectionRange: { start: { line: 3, character: 30 }, end: { line: 3, character: 43 } }, targetRange: { start: { line: 0, character: 0 }, end: { line: 4, character: 0 } }, targetSelectionRange: { start: { line: 0, character: 9 }, end: { line: 0, character: 21 } }, targetUri: "file:///project/refs.bib" }];
const LABEL_LINK = [{ targetRange: { start: { line: 2, character: 8 }, end: { line: 2, character: 19 } }, targetSelectionRange: { start: { line: 2, character: 8 }, end: { line: 2, character: 19 } }, targetUri: "file:///project/main.typ" }];

describe("normalizeLocations", () => {
  it("reads LocationLink[] (what tinymist sends)", () => {
    expect(normalizeLocations(BIB_LINK)).toEqual([{ path: "refs.bib", line: 1, column: 10, endLine: 1, endColumn: 22, block: { from: 1, to: 4 } }]);
    expect(normalizeLocations(LABEL_LINK)).toEqual([{ path: "main.typ", line: 3, column: 9, endLine: 3, endColumn: 20, block: undefined }]);
  });
  it("reads Location and Location[]", () => {
    const loc = { uri: "file:///project/a%20b/c.typ", range: { start: { line: 0, character: 2 }, end: { line: 0, character: 5 } } };
    expect(normalizeLocations(loc)[0]).toMatchObject({ path: "a b/c.typ", line: 1, column: 3 });
    expect(normalizeLocations([loc, loc])).toHaveLength(2);
  });
  it("drops null, empty and outside-project targets", () => {
    expect(normalizeLocations(null)).toEqual([]);
    expect(normalizeLocations([])).toEqual([]);
    expect(normalizeLocations([{ uri: "file:///elsewhere/x.typ", range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } }])).toEqual([]);
  });
});
