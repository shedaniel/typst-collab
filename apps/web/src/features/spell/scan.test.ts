import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { typst_lezer } from "codemirror-lang-typst/lezer";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { scanProse, type ScanOptions } from "./scan";
import { dictionaryFor } from "./languages";

const base: ScanOptions = { defaultLang: "en", comments: false, writing: false, ignoreCaps: true, ignoreCamel: true };
const scan = (doc: string, o: Partial<ScanOptions> = {}) => scanProse(EditorState.create({ doc, extensions: [typst_lezer()] }), { ...base, ...o });
const words = (doc: string, o?: Partial<ScanOptions>) => scan(doc, o).filter((t) => t.kind === "word").map((t) => t.word);

describe("scanProse", () => {
  it("returns prose words only", () => {
    expect(words("= A heading\nSome prose here.")).toEqual(["heading", "Some", "prose", "here"]);
  });
  it("skips code, strings, math, raw, labels, refs and links", () => {
    const doc = '#let thing = "string literal"\n$ x = frac(aaa, bbb) $ `raw text` <lbl> @ref https://exampel.com\nreal words';
    expect(words(doc)).toEqual(["real", "words"]);
  });
  it("keeps contractions together", () => {
    expect(words("Don't flag it's fine")).toEqual(["Don't", "flag", "it's", "fine"]);
  });
  it("ignores ALL CAPS and camelCase unless told otherwise", () => {
    expect(words("NASA and camelCase words")).toEqual(["and", "words"]);
    expect(words("NASA", { ignoreCaps: false })).toEqual(["NASA"]);
  });
  it("skips words glued to digits, paths and addresses", () => {
    expect(words("abc123 file.typ me@x.org plain")).toEqual(["plain"]);
  });
  it("checks comments only when enabled", () => {
    expect(words("// comment words\ntext")).toEqual(["text"]);
    expect(words("// comment words\ntext", { comments: true })).toEqual(["comment", "words", "text"]);
  });
  it("assigns languages from #set text(lang) and #text(lang)[…]", () => {
    const t = scan('Hello\n#text(lang: "fr")[Bonjour]\nBack\n#set text(lang: "de")\nHallo');
    const by = Object.fromEntries(t.filter((x) => x.kind === "word").map((x) => [x.word, x.lang]));
    expect(by).toMatchObject({ Hello: "en", Bonjour: "fr", Back: "en", Hallo: "de" });
  });
  it("drops languages without a dictionary", () => {
    expect(words('#set text(lang: "zh")\n中文 text')).toEqual([]);
  });
  it("never flags words in scripts without a dictionary", () => {
    expect(words("你好 world")).toEqual(["world"]);
    expect(words("こんにちは 안녕하세요 สวัสดี مرحبا Привет hello")).toEqual(["hello"]);
    expect(words("mixed你好word plain")).toEqual(["plain"]);
  });
  it("flags repeated words and double spaces when writing checks are on", () => {
    const kinds = scan("the the cat  sat", { writing: true }).map((t) => t.kind);
    expect(kinds).toContain("repeat");
    expect(kinds).toContain("space");
  });
});

describe("dictionaryFor", () => {
  it("maps regions to dictionaries", () => {
    expect(dictionaryFor("en", "gb")).toBe("en-gb");
    expect(dictionaryFor("en")).toBe("en");
    expect(dictionaryFor("de-AT")).toBe("de");
    expect(dictionaryFor("ja")).toBeNull();
  });
});

describe("scanProse in notes", () => {
  const md = (doc: string, kind: ScanOptions["kind"] = "markdown") => {
    const state = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });
    ensureSyntaxTree(state, doc.length, 1000);
    return scanProse(state, { ...base, kind }).filter((t) => t.kind === "word").map((t) => t.word);
  };
  it("checks Markdown prose and skips code, URLs, link targets and HTML", () => {
    const doc = "# Titel words\n\nSome `codee spans` and [a label](https://exampel.com/pathh \"a titel\") plus <https://autolinkk.org> and <span class=\"clasz\">tagged</span>.\n\n```js\nconst fencedd = 1;\n```\n\n    indentedd code\n\n[ref]: https://refdeff.example\n";
    expect(md(doc)).toEqual(["Titel", "words", "Some", "and", "label", "plus", "and", "tagged"]);
  });
  it("checks every word of plain text", () => {
    expect(md("Plain text with https://x.org and more.", "text")).toEqual(["Plain", "text", "with", "and", "more"]);
  });
  it("checks nothing in data and code files", () => {
    expect(md('{"keyy": "valuee"}', "code")).toEqual([]);
  });
});
