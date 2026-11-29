import { describe, expect, test } from "bun:test";
import { describeOccurrences, explainMissingText, numbered, occurrences, sourceExcerpt } from "./excerpt";

const doc = ["#set page(width: 10cm)", "= Title", "", "#let greet(name) = [Hello #name]", "#greet(\"a\")", "#greet(\"b\")"].join("\n");

describe("excerpts", () => {
  test("sourceExcerpt marks the column range with surrounding lines", () => {
    expect(sourceExcerpt(doc, 4, 6, 11)).toBe(["3 | ", "4 | #let greet(name) = [Hello #name]", "  |      ^^^^^", "5 | #greet(\"a\")"].join("\n"));
    expect(sourceExcerpt(doc, 99, 1)).toBe("");
  });

  test("numbered clamps its range", () => {
    expect(numbered(["a", "b", "c"], 0, 2)).toBe("1 | a\n2 | b");
  });
});

describe("explainMissingText", () => {
  test("points at whitespace-only differences", () => {
    const msg = explainMissingText(doc, "#let greet(name)  =  [Hello #name]");
    expect(msg).toContain("whitespace differs");
    expect(msg).toContain("4 | #let greet(name) = [Hello #name]");
  });

  test("detects CRLF files", () => {
    expect(explainMissingText("a\r\nb\r\n", "a\nb")).toContain("CRLF");
  });

  test("suggests the closest lines for typos and says so when nothing resembles", () => {
    const msg = explainMissingText(doc, "#let greet(nme) = [Hello #name]");
    expect(msg).toContain("Closest match near line 4");
    expect(explainMissingText(doc, "completely unrelated text here")).toContain("No line resembles");
    expect(explainMissingText(doc, "   \n  ")).toContain("empty");
  });
});

describe("occurrences", () => {
  test("lists matches with line numbers", () => {
    const at = occurrences(doc, "#greet");
    expect(at).toHaveLength(2);
    expect(describeOccurrences(doc, at)).toBe('2 matches (line 5: #greet("a"); line 6: #greet("b"))');
  });
});
