import { describe, expect, it } from "vitest";
import { compileTypst, hasTypst } from "~/testing/typstCli";
import {
  booktabs, buildTable, deleteCol, deleteRow, insertCol, insertRow, isBooktabs, looksTabular, merge, mergeBlocker, newTable, parseDelimited,
  parseFigureTable, parseTable, pasteRows, split, tableFromRows, type TableModel,
} from "./tableModel";

const fill = (m: TableModel) => { let n = 0; m.grid.forEach((row) => row.forEach((c) => { if (c) c.text = `c${n++}`; })); return m; };
const strip = (src: string) => src.replace(/^#/, "");

/** Every option combination the dialog can produce. */
function variants(): [string, TableModel][] {
  const out: [string, TableModel][] = [];
  const base = () => fill(newTable(4, 3));
  out.push(["plain", base()]);
  out.push(["no header", { ...base(), headerRows: 0 }]);
  out.push(["two header rows", { ...base(), headerRows: 2 }]);
  out.push(["colspan", merge(base(), { r1: 1, c1: 0, r2: 1, c2: 1 })]);
  out.push(["rowspan", merge(base(), { r1: 1, c1: 2, r2: 3, c2: 2 })]);
  out.push(["block span", merge(base(), { r1: 2, c1: 0, r2: 3, c2: 1 })]);
  out.push(["header colspan", merge(base(), { r1: 0, c1: 1, r2: 0, c2: 2 })]);
  for (const stroke of ["default", "thin", "none", "horizontal", "custom"] as const) out.push([`stroke ${stroke}`, { ...base(), stroke, strokeCustom: "0.8pt + rgb(\"#888888\")" }]);
  for (const f of ["header", "striped", "header-striped"] as const) out.push([`fill ${f}`, { ...base(), fill: f }]);
  out.push(["booktabs", booktabs(base())]);
  out.push(["rules", { ...base(), hlines: [{ at: 1 }, { at: 3, stroke: "1pt + red" }], vlines: [{ at: 1 }, { at: 2, stroke: "0.5pt" }] }]);
  const aligned = base(); aligned.cols = [{ align: "left", width: "auto" }, { align: "center", width: "1fr" }, { align: "right", width: "3cm" }];
  out.push(["align + widths", aligned]);
  const same = base(); same.cols.forEach((c) => { c.align = "center"; c.width = "25%"; });
  out.push(["uniform align", same]);
  const cell = base(); cell.grid[2]![1] = { text: "x", colspan: 1, rowspan: 1, align: "right", fill: "luma(220)" };
  out.push(["cell align/fill", cell]);
  out.push(["inset/gutter", { ...base(), inset: "6pt", gutter: "2pt" }]);
  out.push(["figure", { ...base(), figure: { caption: "Results [final]", label: "tab:res" } }]);
  out.push(["brackets in text", (() => { const m = base(); m.grid[1]![0]!.text = "a ] b"; return m; })()]);
  out.push(["markup", (() => { const m = base(); m.grid[1]![0]!.text = "*bold* and $x^2$ and [nested]"; return m; })()]);
  return out;
}

describe("builder + parser", () => {
  it.each(variants())("round-trips %s", (_, m) => {
    const src = buildTable(m);
    const parsed = m.figure ? parseFigureTable(strip(src).replace(/\s*<[^>]+>$/, ""), m.figure.label) : parseTable(strip(src));
    expect(parsed, src).not.toBeNull();
    expect(buildTable(parsed!)).toBe(src);
  });

  it("parses hand-written tables", () => {
    const m = parseTable(`table(
  columns: (1fr, auto),
  align: (left, right),
  table.header([*Item*], [*Price*]),
  table.hline(),
  [Apple], [1.00],
  table.cell(colspan: 2, align: center)[Total],
)`)!;
    expect(m).not.toBeNull();
    expect(m.headerRows).toBe(1);
    expect(m.grid[0]![0]!.text).toBe("Item");
    expect(m.hlines).toEqual([{ at: 1 }]);
    expect(m.grid[2]![0]).toMatchObject({ colspan: 2, align: "center", text: "Total" });
    expect(m.grid[2]![1]).toBeNull();
    expect(m.cols.map((c) => c.width)).toEqual(["1fr", "auto"]);
  });

  it("places cells around rowspans like Typst", () => {
    const m = parseTable("table(columns: 3, table.cell(rowspan: 2)[a], [b], [c], [d], [e])")!;
    expect(m.grid[1]![0]).toBeNull();
    expect(m.grid[1]![1]!.text).toBe("d");
    expect(m.grid[1]![2]!.text).toBe("e");
  });

  it("pads a short last row and keeps non-bold headers", () => {
    const m = parseTable("table(columns: 2, table.header([A], [B]), [x])")!;
    expect(m.grid[1]![1]!.text).toBe("");
    expect(m.boldHeader).toBe(false);
    expect(buildTable(m)).toContain("table.header([A], [B])");
  });

  it.each([
    "table(columns: 3, ..range(3).map(i => [#i]))",
    "table(columns: 2, [a], [b], foo: 1)",
    "table(columns: 2, [a], 1 + 2)",
    "table(columns: 2, table.cell(x: 1)[a])",
    "table(columns: 2, [a], [b], // note\n [c])",
    "table(columns: 2, fill: (x, y) => red, [a])",
    "table(columns: 2, stroke: (left: 1pt), [a])",
    "table(columns: 2, align: (left), [a])",
    "table(columns: 2, table.cell(colspan: 3)[a])",
    "table(columns: 2, [a], table.header([h], [i]))",
    "table(columns: 2, [a], [b])[trailing]",
    "table(columns: 2, [unbalanced)",
    'table(columns: 2, "string", [b])',
  ])("rejects %s", (src) => {
    expect(parseTable(src)).toBeNull();
  });

  it("parses figure-wrapped tables", () => {
    const m = parseFigureTable("figure(table(columns: 2, [a], [b]), caption: [Data])", "tab:x")!;
    expect(m.figure).toEqual({ caption: "Data", label: "tab:x" });
    expect(parseFigureTable("figure(table(columns: 2, [a], [b]), kind: table)")).toBeNull();
  });
});

describe("grid operations", () => {
  it("merge, split and blockers", () => {
    const m = fill(newTable(3, 3));
    expect(mergeBlocker(m, { r1: 0, c1: 0, r2: 1, c2: 0 })).toMatch(/header/);
    const mm = merge(m, { r1: 1, c1: 0, r2: 2, c2: 1 });
    expect(mm.grid[1]![0]).toMatchObject({ rowspan: 2, colspan: 2, text: "c3 c4 c6 c7" });
    const sp = split(mm, { r1: 2, c1: 1, r2: 2, c2: 1 });
    expect(sp.grid.flat().every((c) => c && c.colspan === 1 && c.rowspan === 1)).toBe(true);
  });

  it("insert/delete rows and cols keep spans", () => {
    const m = merge(fill(newTable(3, 3)), { r1: 1, c1: 0, r2: 2, c2: 0 });
    const r = insertRow(m, 2);
    expect(r.grid[1]![0]!.rowspan).toBe(3);
    expect(deleteRow(r, 1).grid[1]![0]!.rowspan).toBe(2);
    const c = insertCol(merge(fill(newTable(2, 3)), { r1: 1, c1: 0, r2: 1, c2: 1 }), 1);
    expect(c.grid[1]![0]!.colspan).toBe(3);
    expect(deleteCol(c, 0).grid[1]![0]!.colspan).toBe(2);
    expect(c.cols.length).toBe(4);
  });

  it("booktabs detection follows row changes", () => {
    const b = booktabs(fill(newTable(3, 2)));
    expect(isBooktabs(b)).toBe(true);
    expect(insertRow(b, 3).hlines.find((l) => l.at === 4)).toBeTruthy();
  });

  it("paste grows the table and escapes markup", () => {
    const m = pasteRows(newTable(2, 2), 1, 1, [["a@b", "$5"], ["x", "y"]]);
    expect(m.grid.length).toBe(3);
    expect(m.cols.length).toBe(3);
    expect(m.grid[1]![1]!.text).toBe("a\\@b");
    expect(m.grid[1]![2]!.text).toBe("\\$5");
  });
});

describe("CSV / TSV", () => {
  it("parses TSV from spreadsheets", () => {
    expect(parseDelimited("a\tb\n1\t2\n")).toEqual([["a", "b"], ["1", "2"]]);
    expect(parseDelimited('"multi\nline"\tx\r\ny\tz')).toEqual([["multi\nline", "x"], ["y", "z"]]);
  });
  it("parses quoted CSV", () => {
    expect(parseDelimited('name,quote\n"Smith, J.","say ""hi"""\n')).toEqual([["name", "quote"], ["Smith, J.", 'say "hi"']]);
    expect(parseDelimited("a;b;c\n1;2,5;3")).toEqual([["a", "b", "c"], ["1", "2,5", "3"]]);
  });
  it("detects tabular text", () => {
    expect(looksTabular("a\tb")).toBe(true);
    expect(looksTabular("a,b\nc,d")).toBe(true);
    expect(looksTabular("Hello, world")).toBe(false);
    expect(looksTabular("one line\nanother, line")).toBe(false);
  });
  it("tableFromRows escapes values", () => {
    const m = tableFromRows([["#a", "b"], ["*c*", "d"]]);
    expect(buildTable(m)).toContain("[*\\#a*]");
  });
});

describe.skipIf(!hasTypst)("builder output compiles with the Typst CLI", () => {
  it.each(variants())("%s", (_, m) => {
    const res = compileTypst(`${buildTable(m)}\n${m.figure?.label ? `See @${m.figure.label}.` : ""}\n`);
    expect(res.diagnostics.filter((d) => d.severity === "error"), res.raw).toEqual([]);
    expect(res.diagnostics, res.raw).toEqual([]);
  });
  it("pasted spreadsheet data compiles", () => {
    const rows = parseDelimited('Name\tE-mail\tPrice\n"Doe, J"\tj@doe.org\t$5\n<x>\t*\t# 1\n- item\t= h\t_u_');
    const res = compileTypst(buildTable(tableFromRows(rows)));
    expect(res.diagnostics, res.raw).toEqual([]);
  });
});
