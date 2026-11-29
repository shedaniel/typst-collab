import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { typst_lezer } from "codemirror-lang-typst/lezer";
import { caretInText } from "./sourceCursor";

/** `|` marks the caret. */
const at = (marked: string) => {
  const pos = marked.indexOf("|");
  const doc = marked.replace("|", "");
  return caretInText(EditorState.create({ doc, extensions: [typst_lezer()] }), pos);
};

describe("caretInText", () => {
  it("is true in prose, headings, lists and content blocks", () => {
    expect(at("Hello wor|ld")).toBe(true);
    expect(at("= Head|ing")).toBe(true);
    expect(at("- list it|em")).toBe(true);
    expect(at("#figure(caption: [te|xt])[]")).toBe(true);
    expect(at("#text(fill: red)[tex|t]")).toBe(true);
  });
  it("is true inside math and raw", () => {
    expect(at("$ x + |y $")).toBe(true);
    expect(at("`ra|w`")).toBe(true);
  });
  it("is false in set/show/let/import, strings and comments", () => {
    expect(at("#set text(si|ze: 11pt)")).toBe(false);
    expect(at("#let na|me = 5")).toBe(false);
    expect(at('#import "a.typ": ab|c')).toBe(false);
    expect(at('#let x = "str|ing"')).toBe(false);
    expect(at("// com|ment")).toBe(false);
  });
  it("is false on blank lines between blocks", () => {
    expect(at("para\n|\nother")).toBe(false);
  });
});
