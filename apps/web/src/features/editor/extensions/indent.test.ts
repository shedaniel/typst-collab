import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { ensureSyntaxTree, getIndentation, IndentContext } from "@codemirror/language";
import { typstLanguage } from "./language";

/** Indentation Enter (insertNewlineAndIndent) gives the new line when pressed at `|`. */
function indentAfter(src: string): number | null {
  const pos = src.indexOf("|");
  const state = EditorState.create({ doc: src.slice(0, pos) + src.slice(pos + 1), extensions: [typstLanguage] });
  ensureSyntaxTree(state, state.doc.length, 5000);
  return getIndentation(new IndentContext(state, { simulateBreak: pos }), pos);
}

describe("indentation after Enter", () => {
  it("does not indent after a complete call or content block", () => {
    for (const line of ["#f(x)|", "#table(columns: 2)[A][B]|", "#strong[A]|", "#let a = (1, 2)|"]) expect(indentAfter(line) ?? 0).toBe(0);
  });
  it("keeps the indentation of a complete call inside an open one", () => {
    expect(indentAfter("#figure(\n  table(columns: 2)|\n)")).toBe(2);
  });
  it("still indents inside an open call", () => {
    expect(indentAfter("#figure(|)")).toBe(0);
    expect(indentAfter("#figure(|")).toBeGreaterThan(0);
  });
});
