import { describe, expect, it } from "vitest";
import { countRun, countSource, DEFAULT_COUNT_OPTIONS, globToRegExp, isExcluded } from "./count";

const opts = DEFAULT_COUNT_OPTIONS;

describe("countSource", () => {
  it("counts visible prose and ignores commands, strings, labels, refs and comments", () => {
    const src = `#set text(size: 11pt)\n= Intro heading\nHello brave new world. <lbl> @ref // a comment of five words\n#let x = "not counted words"\n`;
    expect(countSource(src, "main.typ", opts).words).toBe(6); // Intro heading Hello brave new world
  });
  it("counts text inside content blocks and captions", () => {
    expect(countSource('#figure(caption: [two words])[], \n', "a.typ", opts).words).toBeGreaterThanOrEqual(2);
  });
  it("includes comments, raw and math only when asked", () => {
    const src = "plain // note here\n`code word`\n$ x + y $\n";
    expect(countSource(src, "a.typ", opts).words).toBe(1);
    expect(countSource(src, "a.typ", { ...opts, comments: true }).words).toBe(3);
    expect(countSource(src, "a.typ", { ...opts, raw: true }).words).toBe(3);
  });
  it("gives non-typst data files zero and other text files their words", () => {
    expect(countSource("@book{a, title={x}}", "refs.bib", opts).words).toBe(0);
    expect(countSource("some notes here", "notes.md", opts).words).toBe(3);
  });
});

describe("countRun", () => {
  it("treats hyphenated and apostrophised words as one", () => {
    expect(countRun("well-known don't", true).words).toBe(2);
  });
  it("counts CJK per character when enabled", () => {
    expect(countRun("你好世界", true).words).toBe(4);
    expect(countRun("你好世界", false).words).toBe(1);
  });
});

describe("exclusion globs", () => {
  it("matches folders, wildcards and bare extensions like .gitignore", () => {
    expect(isExcluded("appendix/a.typ", ["appendix/**"])).toBe(true);
    expect(isExcluded("refs.bib", ["*.bib"])).toBe(true);
    expect(isExcluded("deep/dir/refs.bib", ["*.bib"])).toBe(true);
    expect(isExcluded("main.typ", ["*.bib", "appendix/**"])).toBe(false);
  });
  it("matches an exact path and its folder contents", () => {
    expect(isExcluded("chapters", ["chapters"])).toBe(true);
    expect(isExcluded("chapters/one.typ", ["chapters"])).toBe(true);
    expect(globToRegExp("a.typ").test("b/a.typ")).toBe(false);
  });
});
