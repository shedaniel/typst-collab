import { describe, expect, it } from "vitest";
import {
  appendEntryEdit, applyEdits, deleteEntryEdit, detectStyle, entryYear, fieldValue, formatAuthors, parseBibtex, parseNames, serializeEntry, toPlain,
  updateEntryEdits,
} from "./bibtex";
import { parseHayagriva } from "./hayagriva";
import { compileTypst, hasTypst } from "~/testing/typstCli";

const CORPUS = String.raw`% Bibliography for the thesis
This line is free text and is ignored; so is user@example.com.

@string{ jcp = "Journal of Computational Physics" }
@String(acm = {ACM})
@preamble{ "\newcommand{\noopsort}[1]{}" }

@comment{ this @article{fake, title={x}} is commented out }

@Article{knuth1984,
  author    = {Donald E. Knuth},
  title     = {Literate Programming},
  journal   = jcp # { (special issue)},
  year      = 1984,
  month     = may,
  volume    = "27",
  pages     = {97--111},
  doi       = {10.1093/comjnl/27.2.97},
}

@inproceedings{vaswani2017attention,
	title={Attention is All you Need},
	author={Vaswani, Ashish and Shazeer, Noam and Parmar, Niki and {Google Brain}},
	booktitle={Advances in Neural Information Processing Systems},
	year={2017}
}

@online{typst,
  author = {{The Typst Project}},
  title = {Typst: {A} markup-based typesetting system},
  date = {2023-03-21},
  url = {https://typst.app},
  urldate = {2024-01-01},
}

@book{goossens93, author = "Michel Goossens and Frank Mittelbach and Alexander Samarin", title = "The {\LaTeX} Companion", publisher = "Addison-Wesley", year = "1993"}

@misc ( m\"uller:2020 ,
  title = {Gr\"o\ss{}e und Ma\ss{}e},
  author = {M\"{u}ller, J{\"o}rg and van der Berg, Anna},
  note = {A {nested {deeply {braced}}} value},
)
`;

describe("parseBibtex", () => {
  const bib = parseBibtex(CORPUS);
  it("finds the real entries only", () => {
    expect(bib.errors).toEqual([]);
    expect(bib.entries.map((e) => e.key)).toEqual(["knuth1984", "vaswani2017attention", "typst", "goossens93", 'm\\"uller:2020']);
  });
  it("resolves strings, months, concatenation and delimiters", () => {
    const k = bib.entries[0]!;
    expect(fieldValue(k, "journal")).toBe("Journal of Computational Physics (special issue)");
    expect(fieldValue(k, "month")).toBe("5");
    expect(fieldValue(k, "year")).toBe("1984");
    expect(k.fields.find((f) => f.key === "volume")!.delim).toBe("quote");
    expect(k.fields.find((f) => f.key === "year")!.delim).toBe("bare");
    expect(bib.strings.get("acm")).toBe("ACM");
    expect(bib.preambles[0]).toContain("noopsort");
  });
  it("keeps exact ranges", () => {
    for (const e of bib.entries) {
      expect(CORPUS[e.range.from]).toBe("@");
      expect(CORPUS.slice(e.keyRange.from, e.keyRange.to)).toBe(e.key);
      for (const f of e.fields) expect(CORPUS.slice(f.range.from, f.range.to).startsWith(f.name)).toBe(true);
    }
  });
  it("handles nested braces, case-insensitive types and parentheses", () => {
    const m = bib.entries[4]!;
    expect(m.type).toBe("misc");
    expect(fieldValue(m, "note")).toBe("A {nested {deeply {braced}}} value");
    expect(toPlain(fieldValue(m, "title"))).toBe("Größe und Maße");
  });
  it("parses CRLF files", () => {
    const crlf = CORPUS.replace(/\n/g, "\r\n");
    const p = parseBibtex(crlf);
    expect(p.entries.length).toBe(5);
    expect(fieldValue(p.entries[0]!, "pages")).toBe("97--111");
  });
  it("recovers from a broken entry", () => {
    const p = parseBibtex("@article{a, title = {unclosed\n\n@book{b, title={ok}}\n");
    expect(p.entries.map((e) => e.key)).toEqual(["b"]);
    expect(p.errors.length).toBe(1);
  });
  it("names, years, display", () => {
    expect(parseNames(fieldValue(bib.entries[1]!, "author")).map((p) => p.family)).toEqual(["Vaswani", "Shazeer", "Parmar", "Google Brain"]);
    expect(parseNames("Donald E. Knuth")[0]).toEqual({ family: "Knuth", given: "Donald E." });
    expect(parseNames("Ludwig van Beethoven")[0]!.family).toBe("van Beethoven");
    expect(formatAuthors(parseNames(fieldValue(bib.entries[3]!, "author")))).toBe("Goossens, Mittelbach & Samarin");
    expect(entryYear(bib.entries[2]!)).toBe("2023");
    expect(toPlain("The {\\LaTeX} Companion")).toBe("The LaTeX Companion");
  });
});

describe("minimal edits", () => {
  const bib = parseBibtex(CORPUS);
  const knuth = bib.entries[0]!;
  it("changes a value in place keeping delimiters and alignment", () => {
    const out = applyEdits(CORPUS, updateEntryEdits(CORPUS, knuth, { fields: { volume: "28", title: "Literate Programming Revisited" } }));
    expect(out).toContain('  volume    = "28",');
    expect(out).toContain("  title     = {Literate Programming Revisited},");
    // nothing else moved
    expect(out.replace("28", "27").replace(" Revisited", "")).toBe(CORPUS);
  });
  it("adds fields in the file's style (aligned / tab indented / no trailing comma)", () => {
    const a = applyEdits(CORPUS, updateEntryEdits(CORPUS, knuth, { fields: { publisher: "OUP" } }));
    expect(a).toContain("  doi       = {10.1093/comjnl/27.2.97},\n  publisher = {OUP},\n}");
    const v = bib.entries[1]!;
    const b = applyEdits(CORPUS, updateEntryEdits(CORPUS, v, { fields: { pages: "5998--6008" } }));
    expect(b).toContain("\tyear={2017},\n\tpages={5998--6008}\n}");
    expect(parseBibtex(b).errors).toEqual([]);
  });
  it("removes fields cleanly", () => {
    const a = applyEdits(CORPUS, updateEntryEdits(CORPUS, knuth, { fields: { doi: null, author: "" } }));
    const p = parseBibtex(a);
    expect(p.errors).toEqual([]);
    expect(p.entries[0]!.fields.map((f) => f.key)).toEqual(["title", "journal", "year", "month", "volume", "pages"]);
    expect(a).toContain("@Article{knuth1984,\n  title     =");
    const v = bib.entries[1]!;
    const b = applyEdits(CORPUS, updateEntryEdits(CORPUS, v, { fields: { year: null } }));
    expect(b).toContain("booktitle={Advances in Neural Information Processing Systems}\n}");
  });
  it("replaces the last field while adding another in one go", () => {
    const v = bib.entries[1]!;
    const b = applyEdits(CORPUS, updateEntryEdits(CORPUS, v, { fields: { year: null, date: "2017-12" } }));
    const p = parseBibtex(b);
    expect(p.errors).toEqual([]);
    expect(fieldValue(p.entries[1]!, "date")).toBe("2017-12");
    expect(fieldValue(p.entries[1]!, "year")).toBe("");
  });
  it("renames key and type", () => {
    const a = applyEdits(CORPUS, updateEntryEdits(CORPUS, knuth, { key: "knuth84", type: "article" }));
    expect(a).toContain("@article{knuth84,\n  author");
  });
  it("deletes an entry and tidies blank lines", () => {
    const a = applyEdits(CORPUS, [deleteEntryEdit(CORPUS, bib.entries[1]!)]);
    expect(a).not.toContain("vaswani");
    expect(a).not.toMatch(/\n\n\n/);
    expect(parseBibtex(a).entries.length).toBe(4);
    const last = bib.entries[4]!;
    const b = applyEdits(CORPUS, [deleteEntryEdit(CORPUS, last)]);
    expect(b.endsWith('year = "1993"}\n')).toBe(true);
  });
  it("appends with one blank line, matching CRLF", () => {
    const e = serializeEntry({ type: "book", key: "new", fields: [{ name: "title", value: "T" }, { name: "year", value: "2001" }] });
    expect(e).toBe("@book{new,\n  title = {T},\n  year = {2001},\n}");
    expect(applyEdits("@misc{a}\n\n\n", [appendEntryEdit("@misc{a}\n\n\n", e)])).toBe(`@misc{a}\n\n${e}\n`);
    expect(applyEdits("", [appendEntryEdit("", e)])).toBe(`${e}\n`);
    const crlf = applyEdits("@misc{a}\r\n", [appendEntryEdit("@misc{a}\r\n", e)]);
    expect(crlf).toBe(`@misc{a}\r\n\r\n${e.replace(/\n/g, "\r\n")}\r\n`);
  });
  it("adds fields to an entry with only a key", () => {
    const s = "@misc{solo}\n";
    const p = parseBibtex(s);
    const out = applyEdits(s, updateEntryEdits(s, p.entries[0]!, { fields: { title: "Hi" } }));
    expect(out).toBe("@misc{solo,\n  title = {Hi},\n}\n");
  });
  it("detects the file style", () => {
    expect(detectStyle(CORPUS, [bib.entries[1]!])).toMatchObject({ indent: "\t", sep: "=", align: 0 });
    expect(detectStyle(CORPUS, [knuth])).toMatchObject({ indent: "  ", align: 9 });
  });
  it("escapes unbalanced braces", () => {
    const e = serializeEntry({ type: "misc", key: "x", fields: [{ name: "note", value: "a } b" }] });
    expect(parseBibtex(e).errors).toEqual([]);
    expect(e).toContain("{a \\} b}");
  });
});

describe("hayagriva", () => {
  it("reads top-level entries", () => {
    const y = `harry:
  type: Book
  title: Harry Potter and the Order of the Phoenix
  author: Rowling, J. K.
  volume: 5
  date: 2003-06-21

electronic:
  type: Web
  title: "Ishkur's Guide to Electronic Music"
  author: ["Ishkur", "Doe, Jane"]
  url:
    value: http://www.techno.org/electronic-music-guide/
  parent:
    type: Periodical
    title: Techno Weekly

multi:
  type: Article
  title:
    value: Nested title
  author:
    - Smith, John
    - name: Lee, Ann
  serial-number:
    doi: 10.1000/xyz
`;
    const e = parseHayagriva(y);
    expect(e.map((x) => x.key)).toEqual(["harry", "electronic", "multi"]);
    expect(e[0]).toMatchObject({ type: "Book", authors: ["Rowling"], date: "2003-06-21", line: 1 });
    expect(e[1]).toMatchObject({ title: "Ishkur's Guide to Electronic Music", authors: ["Ishkur", "Doe"], url: "http://www.techno.org/electronic-music-guide/", venue: "Techno Weekly" });
    expect(e[2]).toMatchObject({ title: "Nested title", authors: ["Smith", "Lee"], doi: "10.1000/xyz" });
  });
});

describe.skipIf(!hasTypst)("compiles with typst", () => {
  it("serialised and edited bibliographies are accepted by #bibliography", () => {
    const bib = parseBibtex(CORPUS);
    // typst's BibLaTeX reader rejects stray "@" in free text; everything else of the corpus is kept
    // (and the parenthesised @string(…)/@misc(…) forms, which it does not support)
    let src = CORPUS.replace(/^This line.*\n/m, "").replace("@String(acm = {ACM})", "@String{acm = {ACM}}").replace(/@misc \(([\s\S]*)\)\n$/, "@misc{$1}\n");
    const parsed = parseBibtex(src);
    src = applyEdits(src, updateEntryEdits(src, parsed.entries[0]!, { fields: { publisher: "OUP", doi: null } }));
    src = applyEdits(src, [appendEntryEdit(src, serializeEntry({ type: "article", key: "fresh2024", fields: [{ name: "title", value: "A {GPU} study & more" }, { name: "author", value: "Doe, Jane and Roe, Rick" }, { name: "journal", value: "Nature" }, { name: "year", value: "2024" }] }))]);
    void bib;
    const r = compileTypst("See @knuth1984, @vaswani2017attention, @typst, @goossens93 and @fresh2024.\n\n#bibliography(\"refs.bib\")\n", { "refs.bib": src.replace(/m\\"uller:2020/, "muller2020") });
    expect(r.raw).not.toMatch(/error/);
    expect(r.ok).toBe(true);
  });
});
