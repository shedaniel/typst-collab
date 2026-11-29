import { describe, expect, it } from "vitest";
import { buildSymbols, definitionsOf, labelDefinitions, symbolInLine, usagesOf } from "./symbols";

const main = '= Intro <sec:intro>\nSee @sec:intro, @fig-x and @yao2023react.\n#ref(<sec:intro>)\n#figure(rect(), caption: [x]) <fig-x>\n// <commented> @gone\n```\n<raw>\n```\n';
const ch = '= Other <other>\nBack to @sec:intro and cite @yao2023react.\n';
const bib = '@article{yao2023react,\n  title={ReAct},\n  year={2023}\n}\n\n@book{knuth,\n  title={TAOCP}\n}\n';
const typ = new Map([["main.typ", main], ["ch.typ", ch]]);
const sym = buildSymbols(typ, [{ key: "yao2023react", path: "refs.bib", line: 1, format: "bibtex" }, { key: "knuth", path: "refs.bib", line: 6, format: "bibtex" }]);
const bibText = (p: string) => (p === "refs.bib" ? bib : undefined);

describe("symbolInLine", () => {
  const line = "See @sec:intro, @fig-x and @yao2023react. x@y.com";
  it("finds references, trimming trailing punctuation", () => {
    expect(symbolInLine(line, 6)).toMatchObject({ kind: "ref", name: "sec:intro", from: 4, to: 14 });
    expect(symbolInLine(line, 18)).toMatchObject({ name: "fig-x" });
    expect(symbolInLine(line, 33)).toMatchObject({ name: "yao2023react" });
    expect(symbolInLine(line, 0)).toBeNull();
  });
  it("ignores e-mail addresses and comments", () => {
    expect(symbolInLine(line, 46)).toBeNull();
    expect(symbolInLine("text // @gone", 10)).toBeNull();
    expect(symbolInLine("see https://a.b/@x", 16)).not.toBeNull(); // a URL is not a comment, but also not our concern here
  });
  it("tells label definitions from label arguments", () => {
    expect(symbolInLine("= Intro <sec:intro>", 12)).toMatchObject({ kind: "label", name: "sec:intro", definition: true });
    expect(symbolInLine("#ref(<sec:intro>)", 8)).toMatchObject({ kind: "label", definition: false });
    expect(symbolInLine("#cite(<k>, form: \"prose\")", 8)).toMatchObject({ definition: false });
  });
});

describe("labelDefinitions", () => {
  it("indexes definitions with 1-based positions, skipping arguments, comments and raw", () => {
    expect(labelDefinitions("main.typ", main).map((d) => [d.name, d.loc.line, d.loc.column])).toEqual([["sec:intro", 1, 9], ["fig-x", 4, 31]]);
  });
});

describe("definitionsOf / usagesOf", () => {
  it("label across files", () => {
    expect(definitionsOf("other", sym, bibText)).toEqual([{ path: "ch.typ", line: 1, column: 9, endLine: 1, endColumn: 16 }]);
  });
  it("citation key resolves to the entry in a .bib file, with its whole block for peeking", () => {
    const [d] = definitionsOf("yao2023react", sym, bibText);
    expect(d).toMatchObject({ path: "refs.bib", line: 1, column: 10, endColumn: 22, block: { from: 1, to: 4 } });
    expect(definitionsOf("knuth", sym, bibText)[0]).toMatchObject({ line: 6, block: { from: 6, to: 8 } });
  });
  it("unknown names resolve to nothing", () => expect(definitionsOf("nope", sym, bibText)).toEqual([]));
  it("all usages of a label: definition and every @ref / ref(<>)", () => {
    expect(usagesOf("sec:intro", sym, bibText).map((l) => `${l.path}:${l.line}:${l.column}`)).toEqual(["ch.typ:2:9", "main.typ:1:9", "main.typ:2:5", "main.typ:3:6"]);
  });
  it("all usages of a citation key include the bib entry and both files' citations", () => {
    expect(usagesOf("yao2023react", sym, bibText).map((l) => `${l.path}:${l.line}`)).toEqual(["ch.typ:2", "main.typ:2", "refs.bib:1"]);
  });
});
