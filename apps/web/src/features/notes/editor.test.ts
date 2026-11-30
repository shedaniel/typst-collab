// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView, type Command } from "@codemirror/view";
import { ensureSyntaxTree } from "@codemirror/language";
import { markdownSupport } from "./language";
import { markdownOutline } from "./outline";
import { fileKind, isMarkdownPath, isNotePath } from "./kind";
import { markdownFormatAt, mdBold, mdBullet, mdCodeBlock, mdDeeper, mdItalic, mdLink, mdNumbered, mdQuote, mdSetHeading, mdShallower, mdTask } from "./commands";

const make = (doc: string, anchor = 0, head = anchor) => {
  const view = new EditorView({ state: EditorState.create({ doc, selection: EditorSelection.single(anchor, head), extensions: [markdownSupport()] }), parent: document.body });
  return view;
};
const run = (cmd: Command, doc: string, anchor?: number, head?: number) => {
  const view = make(doc, anchor, head);
  cmd(view);
  const out = { doc: view.state.doc.toString(), sel: view.state.selection.main };
  view.destroy();
  return out;
};

describe("file kinds", () => {
  it("decides what an editor does with a file", () => {
    expect(["a.typ", "a.typc", "dir/a.md", "a.markdown", "a.txt", "refs.bib", "d.json", "x.yml", "t.csv", "A.MD", "noext"].map(fileKind)).toEqual(["typst", "typst", "markdown", "markdown", "text", "code", "code", "code", "code", "markdown", "code"]);
    expect(isMarkdownPath("n.md")).toBe(true);
    expect(isMarkdownPath("n.markdown")).toBe(false); // not a text extension of the project: stored as an asset
    expect(isNotePath("n.txt") && isNotePath("n.md") && !isNotePath("a.typ") && !isNotePath("r.bib")).toBe(true);
  });
});

describe("Markdown writing commands", () => {
  it("bold and italic wrap the word, the selection, or an empty caret, and toggle back", () => {
    expect(run(mdBold, "a word here", 3, 3).doc).toBe("a **word** here");
    expect(run(mdItalic, "say hello", 4, 9).doc).toBe("say _hello_");
    expect(run(mdBold, "x **word** y", 4, 8).doc).toBe("x word y");
    expect(run(mdBold, "", 0).doc).toBe("****");
  });
  it("link wraps the selection and selects the address", () => {
    const r = run(mdLink, "see docs now", 4, 8);
    expect(r.doc).toBe("see [docs](https://) now");
    expect(r.doc.slice(r.sel.from, r.sel.to)).toBe("https://");
    expect(run(mdLink, "", 0).doc).toBe("[text](https://)");
  });
  it("heading levels replace the marker, level 0 removes it, deeper and shallower step", () => {
    expect(run(mdSetHeading(2), "Title").doc).toBe("## Title");
    expect(run(mdSetHeading(1), "### Title").doc).toBe("# Title");
    expect(run(mdSetHeading(0), "## Title").doc).toBe("Title");
    expect(run(mdDeeper, "## T").doc).toBe("### T");
    expect(run(mdShallower, "## T").doc).toBe("# T");
    expect(run(mdShallower, "# T").doc).toBe("# T");
    expect(run(mdDeeper, "###### T").doc).toBe("###### T");
    expect(mdDeeper(make("plain"))).toBe(false); // not a heading: the key falls through to indenting
  });
  it("list prefixes apply to every selected line and toggle off again", () => {
    expect(run(mdBullet, "a\nb\n\nc", 0, 6).doc).toBe("- a\n- b\n\n- c");
    expect(run(mdBullet, "- a\n- b", 0, 7).doc).toBe("a\nb");
    expect(run(mdNumbered, "a\nb", 0, 3).doc).toBe("1. a\n2. b");
    expect(run(mdNumbered, "- a\n- b", 0, 7).doc).toBe("1. a\n2. b"); // converts instead of stacking markers
    expect(run(mdTask, "a", 0).doc).toBe("- [ ] a");
    expect(run(mdQuote, "a\nb", 0, 3).doc).toBe("> a\n> b");
    expect(run(mdQuote, "> a", 0).doc).toBe("a");
    expect(run(mdBullet, "", 0).doc).toBe("- ");
  });
  it("a code block wraps the selection on its own lines", () => {
    expect(run(mdCodeBlock, "x = 1", 0, 5).doc).toBe("```\nx = 1\n```\n");
  });
});

describe("Markdown structure", () => {
  const outline = (doc: string) => {
    const state = EditorState.create({ doc, extensions: [markdownSupport()] });
    ensureSyntaxTree(state, doc.length, 1000);
    return markdownOutline(state);
  };
  it("lists ATX and setext headings with their line and depth, not code", () => {
    const o = outline("# One ##\n\ntext\n\n## Two\n\nThree\n=====\n\n```md\n# not a heading\n```\n\n    # nor this\n\n### 4 `code` *em*\n");
    expect(o.map((h) => [h.name, h.line, h.depth])).toEqual([["One", 1, 0], ["Two", 5, 1], ["Three", 7, 0], ["4 `code` *em*", 16, 2]]);
  });
  it("toolbar state at the caret", () => {
    const state = (doc: string) => { const s = EditorState.create({ doc, extensions: [markdownSupport()] }); ensureSyntaxTree(s, doc.length, 1000); return s; };
    expect(markdownFormatAt(state("a **bold** b"), 6)).toMatchObject({ bold: true, italic: false });
    expect(markdownFormatAt(state("a _it_ and `code`"), 4)).toMatchObject({ italic: true, raw: false });
    expect(markdownFormatAt(state("a _it_ and `code`"), 14)).toMatchObject({ raw: true });
    expect(markdownFormatAt(state("## Head"), 4)).toMatchObject({ heading: 2 });
    expect(markdownFormatAt(state("- item"), 4)).toMatchObject({ bullet: true });
    expect(markdownFormatAt(state("1. item"), 4)).toMatchObject({ numbered: true });
    expect(markdownFormatAt(state("> q"), 3)).toMatchObject({ quote: true });
    expect(markdownFormatAt(state("see [x](http://y)"), 6)).toMatchObject({ link: true });
  });
});
