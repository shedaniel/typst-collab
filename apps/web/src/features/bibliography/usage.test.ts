import { describe, expect, it } from "vitest";
import { applyEdits } from "./bibtex";
import { citationSource, findCitations, hasBibliographyCall, isLabelLiteral, maskTypst, renameCitationEdits } from "./usage";

const SRC = `= Intro <intro>
As shown by @knuth1984 and @vaswani2017attention[p. 3], see also #cite(<typst>, form: "prose").
Mail me at someone@example.com. Ends a sentence @knuth1984.
// @commented in a line comment
/* block @hidden /* nested @deeper */ still @hidden2 */
Inline \`@raw\` and
\`\`\`typ
@fenced
\`\`\`
Link https://example.com//path @after-link
#let x = cite(label("odd/key"))
#ref(<intro>) \\@escaped
#bibliography("refs.bib")
`;

describe("findCitations", () => {
  const uses = findCitations("main.typ", SRC);
  it("finds live citations and skips comments, raw, e-mails, escapes", () => {
    expect(uses.map((u) => `${u.kind}:${u.key}`)).toEqual([
      "ref:knuth1984", "ref:vaswani2017attention", "cite:typst", "ref:knuth1984", "ref:after-link", "cite-label:odd/key", "cite:intro",
    ]);
  });
  it("reports ranges and positions", () => {
    const u = uses[0]!;
    expect(SRC.slice(u.from, u.to)).toBe("knuth1984");
    expect(SRC.slice(u.syntaxFrom, u.syntaxTo)).toBe("@knuth1984");
    expect(u.line).toBe(2);
    const c = uses[2]!;
    expect(SRC.slice(c.syntaxFrom, c.syntaxTo)).toBe("<typst>");
    expect(uses[3]!.line).toBe(3);
  });
  it("mask keeps length and newlines", () => {
    const m = maskTypst(SRC);
    expect(m.length).toBe(SRC.length);
    expect(m.split("\n").length).toBe(SRC.split("\n").length);
    expect(hasBibliographyCall(SRC)).toBe(true);
    expect(hasBibliographyCall("// #bibliography(\"x.bib\")")).toBe(false);
  });
});

describe("renameCitationEdits", () => {
  const uses = findCitations("main.typ", SRC);
  it("renames simple keys in place", () => {
    const edits = renameCitationEdits(uses, "knuth1984", "knuth84").get("main.typ")!;
    expect(edits.length).toBe(2);
    const out = applyEdits(SRC, edits);
    expect(out).toContain("@knuth84 and");
    expect(out).toContain("sentence @knuth84.");
  });
  it("switches syntax for keys that are not label literals", () => {
    const out = applyEdits(SRC, renameCitationEdits(uses, "typst", "typst/2023").get("main.typ")!);
    expect(out).toContain('#cite(label("typst/2023"), form: "prose")');
    const out2 = applyEdits(SRC, renameCitationEdits(uses, "knuth1984", "k/1").get("main.typ")!);
    expect(out2).toContain('#cite(label("k/1")) and');
    const out3 = applyEdits(SRC, renameCitationEdits(uses, "odd/key", "plain").get("main.typ")!);
    expect(out3).toContain('cite(label("plain"))');
  });
  it("builds citation source for a context", () => {
    expect(citationSource("a1", "markup")).toBe("@a1");
    expect(citationSource("a1", "markup", "cite")).toBe("#cite(<a1>)");
    expect(citationSource("a1", "code")).toBe("cite(<a1>)");
    expect(citationSource("a/b", "markup")).toBe('#cite(label("a/b"))');
    expect(isLabelLiteral("x.")).toBe(false);
  });
});
