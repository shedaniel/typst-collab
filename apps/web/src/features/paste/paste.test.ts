// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { compileTypst, hasTypst } from "~/testing/typstCli";
import { buildTable, tableFromRows } from "~/features/tables/tableModel";
import { planPaste, looksLikeTypst } from "./detect";
import { escapeText } from "./escape";
import { htmlToTypst } from "./html";
import { looksLikeMarkdown, markdownToTypst } from "./markdown";

const ctx = { inMath: false, inCode: false };

const GOOGLE_DOCS = `<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1234"><h1 dir="ltr"><span style="font-size:20pt;font-weight:400;">Results</span></h1><p dir="ltr"><span style="font-weight:400;">We measured </span><span style="font-weight:700;">latency</span><span style="font-weight:400;"> and </span><span style="font-style:italic;">throughput</span><span style="font-weight:400;">, see </span><a href="https://example.com/data"><span style="text-decoration:underline;">the data</span></a><span>.</span></p><ul><li dir="ltr"><p dir="ltr"><span>first point</span></p></li><li dir="ltr"><p dir="ltr"><span style="text-decoration:line-through;">second</span></p></li></ul></b>`;

const WORD = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><body><!--StartFragment--><h2>Method</h2><p class=MsoNormal>Plain <b>bold</b> and <i>italic</i> costs $5 #1 at 50% <u>under</u><o:p></o:p></p>
<p class=MsoListParagraphCxSpFirst style='text-indent:-18.0pt;mso-list:l0 level1 lfo1'><span style='mso-list:Ignore'>·<span>&nbsp;&nbsp;</span></span>Apples<o:p></o:p></p>
<p class=MsoListParagraphCxSpLast style='text-indent:-18.0pt;mso-list:l0 level2 lfo1'><span style='mso-list:Ignore'>o<span>&nbsp;</span></span>Green ones<o:p></o:p></p>
<p class=MsoListParagraph style='mso-list:l1 level1 lfo2'><span style='mso-list:Ignore'>1.<span> </span></span>Step one</p>
<table class=MsoTableGrid><tr><td><p><b>Name</b></p></td><td><p><b>Qty</b></p></td></tr><tr><td colspan=2><p>Total: 3</p></td></tr></table><!--EndFragment--></body></html>`;

const WEB = `<article><h3>Install</h3><p>Run <code>npm i x</code> then:</p><pre><code class="language-bash">echo "hi"
ls *.typ</code></pre><blockquote><p>Quoted <em>wisdom</em>.</p></blockquote><p>Email a@b.c, see <a href="https://typst.app">https://typst.app</a> and <img src="https://example.com/a.png" alt="diagram">. H<sub>2</sub>O and x<sup>2</sup>, <mark>marked</mark>, mid<b>word</b>bold.</p><table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td rowspan="2">2</td></tr><tr><td>3</td></tr></tbody></table></article>`;

const VSCODE = `<meta charset='utf-8'><div style="color: #d4d4d4;background-color: #1e1e1e;font-family: Menlo, Monaco, 'Courier New', monospace;font-weight: normal;font-size: 12px;line-height: 18px;white-space: pre;"><div><span style="color: #569cd6;">#set</span><span style="color: #d4d4d4;"> page(width: 10cm)</span></div></div>`;

describe("html → typst", () => {
  it("Google Docs (style-based marks, non-bold wrapper, lists, links)", () => {
    const r = htmlToTypst(GOOGLE_DOCS, "Results\nWe measured latency and throughput, see the data.\nfirst point\nsecond")!;
    expect(r.typst).toBe('= Results\n\nWe measured *latency* and _throughput_, see #link("https://example.com/data")[#underline[the data]].\n\n- first point\n- #strike[second]');
  });
  it("Word (mso lists with levels, escapes, tables with spans)", () => {
    const r = htmlToTypst(WORD, "Method …")!;
    expect(r.typst).toContain("== Method");
    expect(r.typst).toContain("Plain *bold* and _italic_ costs \\$5 \\#1 at 50% #underline[under]");
    expect(r.typst).toContain("- Apples\n  - Green ones\n+ Step one");
    expect(r.typst).toContain("+ Step one");
    expect(r.typst).toContain("#table(\n  columns: 2,\n  [*Name*], [*Qty*],\n  table.cell(colspan: 2)[Total: 3],\n)");
    expect(r.tables).toBe(1);
  });
  it("web page (code, pre, quote, images as links, sub/sup, glued bold, header + rowspan)", () => {
    const r = htmlToTypst(WEB, "Install …")!;
    expect(r.typst).toContain("=== Install");
    expect(r.typst).toContain("Run `npm i x` then:");
    expect(r.typst).toContain('```bash\necho "hi"\nls *.typ\n```');
    expect(r.typst).toContain("#quote(block: true)[\n  Quoted _wisdom_.\n]");
    expect(r.typst).toContain('#link("https://example.com/a.png")[diagram]');
    expect(r.typst).toContain("H#sub[2]O and x#super[2], #highlight[marked], mid#strong[word]bold.");
    expect(r.typst).toContain("Email a\\@b.c, see https://typst.app");
    expect(r.typst).toContain("table.header([A], [B]),\n  [1], table.cell(rowspan: 2)[2],\n  [3],");
    expect(r.images).toEqual(["https://example.com/a.png"]);
  });
  it("leaves code from editors and markup-free HTML alone", () => {
    expect(htmlToTypst(VSCODE, "#set page(width: 10cm)")).toBeNull();
    expect(htmlToTypst("<span>just words</span>", "just words")).toBeNull();
  });
});

describe("markdown → typst", () => {
  const MD = `# Title

Some **bold**, *italic*, ~~gone~~ and \`code\` with a [link](https://x.org) and snake_case_name.

## List
- one
- two
  - nested
1. first
2. second
- [ ] todo
- [x] done

> quoted
> text

| Name | Value |
|:-----|------:|
| a    | 1     |
| b    | 2     |

\`\`\`js
const x = 1 * 2;
\`\`\`

---
Price: $5 #tag @someone <b>
`;
  it("converts the common constructs", () => {
    expect(looksLikeMarkdown(MD)).toBe(true);
    const t = markdownToTypst(MD);
    expect(t).toContain("= Title");
    expect(t).toContain('Some *bold*, _italic_, #strike[gone] and `code` with a #link("https://x.org")[link] and snake\\_case\\_name.');
    expect(t).toContain("== List\n- one\n- two\n  - nested\n1. first\n2. second\n- ☐ todo\n- ☒ done");
    expect(t).toContain("#quote(block: true)[\n  quoted\n  text\n]");
    expect(t).toContain("#table(\n  columns: 2,\n  align: (left, right),\n  table.header([Name], [Value]),\n  [a], [1],\n  [b], [2],\n)");
    expect(t).toContain("```js\nconst x = 1 * 2;\n```");
    expect(t).toContain("#line(length: 100%)");
    expect(t).toContain("Price: \\$5 \\#tag \\@someone \\<b>");
  });
  it("does not claim Typst, code or prose", () => {
    expect(looksLikeMarkdown("= Heading\n\n#set text(11pt)\n- a\n- b")).toBe(false);
    expect(looksLikeMarkdown("import { a } from 'b';\nconst c = 1;")).toBe(false);
    expect(looksLikeMarkdown("A normal sentence. Another one.")).toBe(false);
  });
});

describe("paste plan", () => {
  it("never alters Typst or code", () => {
    expect(planPaste("#set page(margin: 1cm)\n= Intro\nHello *world*", "", ctx).kind).toBe("plain");
    expect(planPaste("#figure(image(\"a.png\"))", "", ctx).kind).toBe("plain");
    expect(planPaste("func main() {\n\tfmt.Println(1)\n}", "", ctx).kind).toBe("plain");
    expect(planPaste("anything **bold**", "", { inMath: false, inCode: true }).kind).toBe("plain");
    expect(looksLikeTypst("See @fig:a and <sec:intro>")).toBe(true);
  });
  it("routes LaTeX, Markdown, tables and HTML", () => {
    expect(planPaste(String.raw`\frac{a}{b} + \alpha`, "", ctx).kind).toBe("latex");
    expect(planPaste(String.raw`\alpha^2`, "", { inMath: true, inCode: false }).kind).toBe("latex");
    expect(planPaste("# Title\n\n- a\n- b", "", ctx).kind).toBe("markdown");
    expect(planPaste("a\tb\n1\t2\n", "<table><tr><td>a</td></tr></table>", ctx).kind).toBe("table");
    expect(planPaste("name,qty\napple,3\npear,4", "", ctx).kind).toBe("table");
    expect(planPaste("Hello world", "<p>Hello <b>world</b></p>", ctx).kind).toBe("html");
    expect(planPaste("hello", "", ctx).kind).toBe("plain");
  });
  it("escapes plain text", () => {
    expect(escapeText("= not a heading\n- not a list\na // b *c* $d$")).toBe("\\= not a heading\n\\- not a list\na \\// b \\*c\\* \\$d\\$");
  });
});

describe.skipIf(!hasTypst)("converted output compiles", () => {
  it("html, markdown and tables", () => {
    const docs = [
      htmlToTypst(GOOGLE_DOCS, "x")!.typst,
      htmlToTypst(WORD, "x")!.typst,
      htmlToTypst(WEB, "x")!.typst,
      markdownToTypst(`# T\n\nA **b** *i* [l](https://a.b) \`c\` x_y $5 #h @u <x>\n\n- a\n  - b\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n\`\`\`py\nprint(1)\n\`\`\`\n> q`),
      buildTable(tableFromRows([["Name", "Price"], ["$5 item", "a@b"], ["*x*", "[y]"]], true)),
    ];
    for (const d of docs) {
      const r = compileTypst(d);
      expect(r.diagnostics.filter((x) => x.severity === "error"), `${d}\n${r.raw}`).toEqual([]);
    }
  });
});
