import { describe, expect, it } from "vitest";
import { countRun, countSource, DEFAULT_COUNT_OPTIONS, globMatch, isExcluded, sanitizeGlobs, MAX_GLOBS, MAX_GLOB_LENGTH } from "./count";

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
    expect(globMatch("a.typ", "b/a.typ")).toBe(false);
  });
});

describe("exclusion globs run in linear time, whatever the document holds", () => {
  it("keeps the documented semantics without a regular expression", () => {
    expect(globMatch("appendix/**", "appendix/a/b/c.typ")).toBe(true);
    expect(globMatch("appendix/**", "appendix")).toBe(true); // `**` also stands for nothing
    expect(globMatch("*.bib", "deep/dir/refs.bib")).toBe(true);
    expect(globMatch("chapters/*/draft.typ", "chapters/one/draft.typ")).toBe(true);
    expect(globMatch("chapters/*/draft.typ", "chapters/one/two/draft.typ")).toBe(false); // `*` stays in a folder
    expect(globMatch("a/**/z.typ", "a/z.typ")).toBe(true); expect(globMatch("a/**/z.typ", "a/b/c/z.typ")).toBe(true);
    expect(globMatch("?.typ", "a.typ")).toBe(true); expect(globMatch("?.typ", "ab.typ")).toBe(false);
    expect(globMatch("draft-*", "notes/draft-1.typ")).toBe(true);
    expect(globMatch("chapters", "chapters/x.typ")).toBe(true); expect(globMatch("chapters", "chapters2/x.typ")).toBe(false);
    expect(globMatch("/appendix/**", "appendix/a.typ")).toBe(true); // a leading slash is ignored
    expect(globMatch("a.b", "aXb")).toBe(false); // dots are literal
  });
  it("a catastrophic pattern costs nothing (it took 11 s as a regular expression)", () => {
    const evil = "*a".repeat(40) + "b"; // 22 wildcards already took 11 s with the old compiler
    const path = "a".repeat(600);
    const t0 = performance.now();
    expect(globMatch(evil.slice(0, MAX_GLOB_LENGTH), path)).toBe(false);
    expect(globMatch("**/".repeat(60) + "x", "a/".repeat(300) + "y")).toBe(false);
    expect(isExcluded(path, [evil, "*".repeat(100) + "z", "?*".repeat(90) + "q"])).toBe(false);
    expect(performance.now() - t0).toBeLessThan(250);
  });
  it("is bounded: over-long patterns never match, the list is capped, junk is dropped", () => {
    expect(globMatch("a".repeat(MAX_GLOB_LENGTH + 1), "a".repeat(MAX_GLOB_LENGTH + 1))).toBe(false);
    const many = Array.from({ length: 500 }, (_, i) => `f${i}/**`);
    expect(sanitizeGlobs(many)).toHaveLength(MAX_GLOBS);
    expect(sanitizeGlobs(["ok/**", "", "   ", 5, null, { a: 1 }, "ok/**", "bad\u0000", "x".repeat(MAX_GLOB_LENGTH + 1)])).toEqual(["ok/**"]);
    expect(sanitizeGlobs("not a list")).toEqual([]); expect(sanitizeGlobs(undefined)).toEqual([]);
  });
  it("an invalid stored value is harmless to every tab", () => {
    expect(isExcluded("main.typ", ["(", "[", "\\", "*[", "(?<=a+)+"] as string[])).toBe(false);
    expect(() => isExcluded("main.typ", [{} as never, 5 as never, null as never])).not.toThrow();
  });
});
