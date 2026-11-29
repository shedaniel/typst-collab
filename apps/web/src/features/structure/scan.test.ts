import { describe, expect, it } from "vitest";
import { scanFigures, scanLabels, scanTodos, summarizeLabels } from "./scan";
import { lexRegions } from "./lex";

describe("lexRegions", () => {
  it("does not treat URLs or strings as comments", () => {
    const t = 'See https://typst.app and #link("https://x.org")[x] // real\n';
    const r = lexRegions(t);
    expect(r.filter((x) => x.kind === "line-comment").map((x) => t.slice(x.from, x.to))).toEqual(["// real"]);
  });
  it("nests block comments and finds raw blocks", () => {
    const t = "a /* x /* y */ z */ b ```\n// not\n``` c `// no`";
    const r = lexRegions(t);
    expect(r.map((x) => x.kind)).toEqual(["block-comment", "raw", "raw"]);
  });
});

describe("scanLabels", () => {
  const main = `= Intro <intro>
See @intro and @fig:cat. Mail me at a@b.com.
#figure(image("cat.png"), caption: [A cat]) <fig:cat>
#ref(<intro>) and #link(<fig:cat>)[the cat]
// @intro in a comment does not count <nope>
\`<raw>\` and @missing.
#let x = label("made")
`;
  it("separates definitions from uses", () => {
    const { defs, uses } = scanLabels("main.typ", main);
    expect(defs.map((d) => d.name)).toEqual(["intro", "fig:cat", "made"]);
    expect(uses.map((u) => `${u.kind}:${u.name}`).sort()).toEqual(["call:fig:cat", "call:intro", "ref:fig:cat", "ref:intro", "ref:missing"].sort());
    expect(defs[0]!.line).toBe(1);
    expect(defs[1]!.line).toBe(3);
  });
  it("counts uses across files", () => {
    const s = summarizeLabels([{ path: "main.typ", text: main }, { path: "ch.typ", text: "As in @intro.\n" }]);
    const intro = s.find((x) => x.name === "intro")!;
    expect(intro.uses.length).toBe(3);
    expect(intro.uses.map((u) => u.path)).toContain("ch.typ");
    expect(s.find((x) => x.name === "made")!.uses.length).toBe(0);
  });
});

describe("scanFigures", () => {
  it("finds figures with kind, caption and label, plus bare tables", () => {
    const t = `#figure(
  image("a.png", width: 80%),
  caption: [A *nice* picture],
) <fig:a>

#figure(table(columns: 2, [a], [b]), caption: figure.caption(position: top)[Numbers])

#figure(
  \`\`\`rust
  fn main() { let x = (1, ")"); }
  \`\`\`,
  caption: "Code",
)

#table(columns: 1, [x]) <tab:bare>
#let f = figure(rect(), kind: "x")
`;
    const f = scanFigures("main.typ", t);
    expect(f.map((x) => [x.kind, x.caption, x.label, x.bare, x.line])).toEqual([
      ["image", "A *nice* picture", "fig:a", false, 1],
      ["table", "Numbers", null, false, 6],
      ["raw", "Code", null, false, 8],
      ["table", "", "tab:bare", true, 15],
      ["other", "", null, false, 16],
    ]);
  });
});

describe("scanTodos", () => {
  it("finds tags in line and block comments only", () => {
    const t = "TODO not a comment\n// TODO: write intro\n/* FIXME(alice) broken ref */\n#let x = 1 // XXX later\n\"// TODO in string\"\n/*\n HACK: works\n*/";
    expect(scanTodos("a.typ", t).map((x) => [x.tag, x.text, x.line])).toEqual([
      ["TODO", "write intro", 2], ["FIXME", "broken ref", 3], ["XXX", "later", 4], ["HACK", "works", 7],
    ]);
  });
});
