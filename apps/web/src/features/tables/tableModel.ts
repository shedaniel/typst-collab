/**
 * Table model for the table dialog: an editable grid with spans, per-column alignment/width, header rows, rules and
 * stroke/fill presets, plus a builder that writes idiomatic Typst and a STRICT parser for `table(...)` source.
 *
 * The parser only accepts what it can reproduce faithfully. Anything else (spread arguments, code cells, explicit cell
 * positions, comments, unknown named arguments, …) returns null so the dialog inserts a fresh table instead of
 * silently rewriting the user's source.
 */

export type ColAlign = "auto" | "left" | "center" | "right";
export type CellAlign = "left" | "center" | "right";

export interface Cell {
  /** Typst markup inside the cell's content block. */
  text: string;
  colspan: number;
  rowspan: number;
  align?: CellAlign;
  /** A Typst colour expression, e.g. `luma(235)` or `rgb("#e0f0ff")`. */
  fill?: string;
}

/** Row-major grid. A cell sits at its top-left corner; slots covered by a span are null. */
export type Grid = (Cell | null)[][];

export interface Column { align: ColAlign; /** `auto`, `1fr`, `3cm`, `25%`, … */ width: string }

export type StrokePreset = "default" | "thin" | "none" | "horizontal" | "custom";
export type FillPreset = "none" | "header" | "striped" | "header-striped";

/** A horizontal (`y`) or vertical (`x`) rule at a grid line index, with an optional stroke. */
export interface Rule { at: number; stroke?: string }

export interface TableModel {
  cols: Column[];
  grid: Grid;
  headerRows: number;
  /** Header cells are wrapped in `*…*` by the builder (and unwrapped by the parser). */
  boldHeader: boolean;
  stroke: StrokePreset;
  /** Used when `stroke` is "custom", e.g. `0.8pt + luma(150)`. */
  strokeCustom: string;
  fill: FillPreset;
  hlines: Rule[];
  vlines: Rule[];
  inset: string;
  gutter: string;
  /** Wrapped in `#figure(…, caption: […]) <label>` when set. */
  figure: { caption: string; label: string } | null;
}

/* ------------------------------------------------------------------ validators */

const NUM = String.raw`\d+(?:\.\d+)?`;
const LENGTH = new RegExp(String.raw`^(?:${NUM}(?:pt|mm|cm|in|em)|0)$`);
const SIZE = new RegExp(String.raw`^(?:auto|${NUM}fr|${NUM}(?:pt|mm|cm|in|em)|${NUM}%)$`);
const NAMED_COLORS = "black|gray|silver|white|navy|blue|aqua|teal|eastern|purple|fuchsia|maroon|red|orange|yellow|olive|green|lime";
const COLOR = new RegExp(String.raw`^(?:luma\(\d{1,3}%?\)|rgb\("#[0-9a-fA-F]{3,8}"\)|(?:${NAMED_COLORS}))(?:\.(?:lighten|darken)\(\d{1,3}%\))?$`);

export const isLength = (s: string) => LENGTH.test(s.trim());
export const isSize = (s: string) => SIZE.test(s.trim());
export const isColor = (s: string) => COLOR.test(s.trim());
const norm = (s: string) => s.replace(/\s+/g, " ").trim();

/** `none`, a length, a colour, or `length + colour` (either order). */
export function isStroke(s: string): boolean {
  const v = norm(s);
  if (v === "none") return true;
  const parts = v.split(/\s*\+\s*/);
  if (parts.length === 1) return isLength(parts[0]!) || isColor(parts[0]!);
  if (parts.length === 2) return (isLength(parts[0]!) && isColor(parts[1]!)) || (isColor(parts[0]!) && isLength(parts[1]!));
  return false;
}

/* ------------------------------------------------------------------ grid helpers */

export const emptyCell = (text = ""): Cell => ({ text, colspan: 1, rowspan: 1 });

export interface Rect { r: number; c: number; rs: number; cs: number; cell: Cell }

export const rowCount = (m: TableModel) => m.grid.length;
export const colCount = (m: TableModel) => m.cols.length;

export function toRects(grid: Grid): Rect[] {
  const out: Rect[] = [];
  grid.forEach((row, r) => row.forEach((cell, c) => { if (cell) out.push({ r, c, rs: cell.rowspan, cs: cell.colspan, cell }); }));
  return out;
}

/** Rebuild a grid from anchored rectangles; uncovered slots get empty cells. */
export function fromRects(rects: Rect[], rows: number, cols: number): Grid {
  const grid: Grid = Array.from({ length: rows }, () => Array.from({ length: cols }, () => null as Cell | null));
  const covered = Array.from({ length: rows }, () => Array.from({ length: cols }, () => false));
  const sorted = [...rects].sort((a, b) => a.r - b.r || a.c - b.c);
  for (const x of sorted) {
    if (x.r >= rows || x.c >= cols || covered[x.r]![x.c]) continue;
    const rs = Math.max(1, Math.min(x.rs, rows - x.r)), cs = Math.max(1, Math.min(x.cs, cols - x.c));
    let fits = true;
    for (let y = x.r; y < x.r + rs && fits; y++) for (let z = x.c; z < x.c + cs; z++) if (covered[y]![z]) { fits = false; break; }
    if (!fits) { covered[x.r]![x.c] = true; grid[x.r]![x.c] = { ...x.cell, rowspan: 1, colspan: 1 }; continue; }
    for (let y = x.r; y < x.r + rs; y++) for (let z = x.c; z < x.c + cs; z++) covered[y]![z] = true;
    grid[x.r]![x.c] = { ...x.cell, rowspan: rs, colspan: cs };
  }
  for (let y = 0; y < rows; y++) for (let z = 0; z < cols; z++) if (!covered[y]![z]) grid[y]![z] = emptyCell();
  return grid;
}

/** The anchor (top-left) of the cell covering (r, c). */
export function anchorAt(grid: Grid, r: number, c: number): Rect | null {
  for (const x of toRects(grid)) if (r >= x.r && r < x.r + x.rs && c >= x.c && c < x.c + x.cs) return x;
  return null;
}

export function newTable(rows: number, cols: number, header = true): TableModel {
  return {
    cols: Array.from({ length: cols }, () => ({ align: "auto" as ColAlign, width: "auto" })),
    grid: Array.from({ length: rows }, () => Array.from({ length: cols }, () => emptyCell())),
    headerRows: header && rows > 1 ? 1 : 0, boldHeader: true,
    stroke: "default", strokeCustom: "0.5pt + gray", fill: "none", hlines: [], vlines: [], inset: "", gutter: "", figure: null,
  };
}

/** Markup characters that would change meaning when a spreadsheet value is pasted into a cell. */
export const escapeMarkup = (s: string) => s.replace(/[\\#$*_@<>[\]`~=+-]/g, (ch, i: number) => (/[=+-]/.test(ch) && i !== 0 ? ch : `\\${ch}`)).replace(/\r?\n/g, " \\ ");

/** Grid of plain values (e.g. from CSV) → table. Values are escaped so they render literally. */
export function tableFromRows(rows: string[][], header = true): TableModel {
  const cols = Math.max(1, ...rows.map((r) => r.length));
  const m = newTable(Math.max(1, rows.length), cols, header);
  m.grid = m.grid.map((row, r) => row.map((_, c) => emptyCell(escapeMarkup(rows[r]?.[c] ?? ""))));
  return m;
}

/** Writes `rows` into the grid starting at (r0, c0), growing the table as needed. */
export function pasteRows(m: TableModel, r0: number, c0: number, rows: string[][]): TableModel {
  const needRows = Math.max(rowCount(m), r0 + rows.length);
  const needCols = Math.max(colCount(m), c0 + Math.max(0, ...rows.map((r) => r.length)));
  let next = resize(m, needRows, needCols);
  const rects = toRects(next.grid);
  // pasting over merged cells splits them first, so each value lands in its own slot
  const hit = (x: Rect) => x.r < r0 + rows.length && x.r + x.rs > r0 && x.c < c0 + Math.max(...rows.map((r) => r.length)) && x.c + x.cs > c0;
  const kept = rects.filter((x) => !(hit(x) && (x.rs > 1 || x.cs > 1)));
  const split = rects.filter((x) => hit(x) && (x.rs > 1 || x.cs > 1)).flatMap((x) => cellsOf(x));
  next = { ...next, grid: fromRects([...kept, ...split], needRows, needCols) };
  rows.forEach((row, y) => row.forEach((v, x) => { const cell = next.grid[r0 + y]?.[c0 + x]; if (cell) cell.text = escapeMarkup(v); }));
  return next;
}

const cellsOf = (x: Rect): Rect[] => {
  const out: Rect[] = [];
  for (let y = 0; y < x.rs; y++) for (let z = 0; z < x.cs; z++) out.push({ r: x.r + y, c: x.c + z, rs: 1, cs: 1, cell: y === 0 && z === 0 ? { ...x.cell, rowspan: 1, colspan: 1 } : emptyCell() });
  return out;
};

const clone = (m: TableModel): TableModel => ({ ...m, cols: m.cols.map((c) => ({ ...c })), grid: m.grid.map((r) => r.map((c) => (c ? { ...c } : null))), hlines: m.hlines.map((l) => ({ ...l })), vlines: m.vlines.map((l) => ({ ...l })), figure: m.figure ? { ...m.figure } : null });

export function resize(m: TableModel, rows: number, cols: number): TableModel {
  rows = Math.max(1, rows); cols = Math.max(1, cols);
  const next = clone(m);
  next.cols = Array.from({ length: cols }, (_, i) => m.cols[i] ? { ...m.cols[i]! } : { align: "auto" as ColAlign, width: "auto" });
  next.grid = fromRects(toRects(m.grid), rows, cols);
  next.headerRows = Math.min(m.headerRows, rows);
  next.hlines = m.hlines.filter((l) => l.at <= rows);
  next.vlines = m.vlines.filter((l) => l.at <= cols);
  return next;
}

/** Insert an empty row before index `at` (0..rows). Spans crossing the gap grow. */
export function insertRow(m: TableModel, at: number): TableModel {
  const rects = toRects(m.grid).map((x) => (x.r >= at ? { ...x, r: x.r + 1 } : x.r + x.rs > at ? { ...x, rs: x.rs + 1 } : x));
  const next = clone(m);
  next.grid = fromRects(rects, rowCount(m) + 1, colCount(m));
  if (at < m.headerRows) next.headerRows++;
  // rules below the insertion point move down; the bottom rule stays at the bottom
  next.hlines = m.hlines.map((l) => (l.at > at || (l.at === at && at === rowCount(m)) ? { ...l, at: l.at + 1 } : l));
  return next;
}

export function deleteRow(m: TableModel, at: number): TableModel {
  if (rowCount(m) <= 1) return m;
  const rects: Rect[] = [];
  for (const x of toRects(m.grid)) {
    if (x.r === at) { if (x.rs > 1) rects.push({ ...x, rs: x.rs - 1 }); continue; }
    if (x.r > at) rects.push({ ...x, r: x.r - 1 });
    else if (x.r + x.rs > at) rects.push({ ...x, rs: x.rs - 1 });
    else rects.push(x);
  }
  const next = clone(m);
  next.grid = fromRects(rects, rowCount(m) - 1, colCount(m));
  if (at < m.headerRows) next.headerRows--;
  next.hlines = dedupe(m.hlines.map((l) => (l.at > at ? { ...l, at: l.at - 1 } : l)));
  return next;
}

export function insertCol(m: TableModel, at: number): TableModel {
  const rects = toRects(m.grid).map((x) => (x.c >= at ? { ...x, c: x.c + 1 } : x.c + x.cs > at ? { ...x, cs: x.cs + 1 } : x));
  const next = clone(m);
  next.cols.splice(at, 0, { align: "auto", width: m.cols.every((c) => c.width === m.cols[0]?.width) ? m.cols[0]?.width ?? "auto" : "auto" });
  next.grid = fromRects(rects, rowCount(m), colCount(m) + 1);
  next.vlines = m.vlines.map((l) => (l.at > at ? { ...l, at: l.at + 1 } : l));
  return next;
}

export function deleteCol(m: TableModel, at: number): TableModel {
  if (colCount(m) <= 1) return m;
  const rects: Rect[] = [];
  for (const x of toRects(m.grid)) {
    if (x.c === at) { if (x.cs > 1) rects.push({ ...x, cs: x.cs - 1 }); continue; }
    if (x.c > at) rects.push({ ...x, c: x.c - 1 });
    else if (x.c + x.cs > at) rects.push({ ...x, cs: x.cs - 1 });
    else rects.push(x);
  }
  const next = clone(m);
  next.cols.splice(at, 1);
  next.grid = fromRects(rects, rowCount(m), colCount(m) - 1);
  next.vlines = dedupe(m.vlines.filter((l) => l.at !== at + 1 || at + 1 === colCount(m)).map((l) => (l.at > at ? { ...l, at: l.at - 1 } : l)));
  return next;
}

const dedupe = (rules: Rule[]) => rules.filter((l, i) => rules.findIndex((k) => k.at === l.at) === i);

export interface Range { r1: number; c1: number; r2: number; c2: number }

/** Grow a selection until it no longer cuts through a merged cell. */
export function expandRange(grid: Grid, sel: Range): Range {
  let { r1, c1, r2, c2 } = { r1: Math.min(sel.r1, sel.r2), c1: Math.min(sel.c1, sel.c2), r2: Math.max(sel.r1, sel.r2), c2: Math.max(sel.c1, sel.c2) };
  const rects = toRects(grid);
  for (let changed = true; changed;) {
    changed = false;
    for (const x of rects) {
      const hits = x.r <= r2 && x.r + x.rs - 1 >= r1 && x.c <= c2 && x.c + x.cs - 1 >= c1;
      if (!hits) continue;
      const nr1 = Math.min(r1, x.r), nc1 = Math.min(c1, x.c), nr2 = Math.max(r2, x.r + x.rs - 1), nc2 = Math.max(c2, x.c + x.cs - 1);
      if (nr1 !== r1 || nc1 !== c1 || nr2 !== r2 || nc2 !== c2) { r1 = nr1; c1 = nc1; r2 = nr2; c2 = nc2; changed = true; }
    }
  }
  return { r1, c1, r2, c2 };
}

/** Why a range cannot be merged, or null when it can. */
export function mergeBlocker(m: TableModel, sel: Range): string | null {
  const r = expandRange(m.grid, sel);
  if (r.r1 === r.r2 && r.c1 === r.c2) return "Select two or more cells to merge";
  if (m.headerRows > 0 && r.r1 < m.headerRows && r.r2 >= m.headerRows) return "Cells can’t be merged across the header boundary";
  return null;
}

export function merge(m: TableModel, sel: Range): TableModel {
  if (mergeBlocker(m, sel)) return m;
  const r = expandRange(m.grid, sel);
  const inside = (x: Rect) => x.r >= r.r1 && x.r <= r.r2 && x.c >= r.c1 && x.c <= r.c2;
  const rects = toRects(m.grid);
  const merged = rects.filter(inside);
  const first = merged.find((x) => x.r === r.r1 && x.c === r.c1)?.cell ?? emptyCell();
  const text = merged.map((x) => x.cell.text.trim()).filter(Boolean).join(" ");
  const next = clone(m);
  next.grid = fromRects([...rects.filter((x) => !inside(x)), { r: r.r1, c: r.c1, rs: r.r2 - r.r1 + 1, cs: r.c2 - r.c1 + 1, cell: { ...first, text } }], rowCount(m), colCount(m));
  return next;
}

/** Split every merged cell that the range touches back into single cells. */
export function split(m: TableModel, sel: Range): TableModel {
  const r = expandRange(m.grid, sel);
  const rects = toRects(m.grid);
  const hit = (x: Rect) => x.r >= r.r1 && x.r <= r.r2 && x.c >= r.c1 && x.c <= r.c2 && (x.rs > 1 || x.cs > 1);
  const next = clone(m);
  next.grid = fromRects([...rects.filter((x) => !hit(x)), ...rects.filter(hit).flatMap(cellsOf)], rowCount(m), colCount(m));
  return next;
}

export const canSplit = (m: TableModel, sel: Range) => { const r = expandRange(m.grid, sel); return toRects(m.grid).some((x) => x.r >= r.r1 && x.r <= r.r2 && x.c >= r.c1 && x.c <= r.c2 && (x.rs > 1 || x.cs > 1)); };

/** Booktabs-style rules: heavier top and bottom, a light one under the header, no other lines. */
export function booktabs(m: TableModel): TableModel {
  const rows = rowCount(m);
  const hlines: Rule[] = [{ at: 0, stroke: "0.8pt" }];
  if (m.headerRows > 0 && m.headerRows < rows) hlines.push({ at: m.headerRows, stroke: "0.5pt" });
  hlines.push({ at: rows, stroke: "0.8pt" });
  return { ...clone(m), stroke: "none", hlines, vlines: [] };
}

export function isBooktabs(m: TableModel): boolean {
  if (m.stroke !== "none" || m.vlines.length) return false;
  const want = booktabs(m).hlines;
  return want.length === m.hlines.length && want.every((w) => m.hlines.some((h) => h.at === w.at && (h.stroke ?? "") === w.stroke));
}

/* ------------------------------------------------------------------ builder */

const HEADER_FILL = "luma(235)";
const STRIPE_FILL = "luma(246)";

function fillExpr(m: TableModel): string | null {
  const h = m.headerRows;
  switch (m.fill) {
    case "none": return null;
    case "header": return h > 0 ? `(_, y) => if y < ${h} { ${HEADER_FILL} }` : null;
    case "striped": return `(_, y) => if calc.odd(y) { ${STRIPE_FILL} }`;
    case "header-striped": return h > 0 ? `(_, y) => if y < ${h} { ${HEADER_FILL} } else if calc.odd(y) { ${STRIPE_FILL} }` : `(_, y) => if calc.odd(y) { ${STRIPE_FILL} }`;
  }
}

function strokeExpr(m: TableModel): string | null {
  switch (m.stroke) {
    case "default": return null;
    case "thin": return "0.5pt";
    case "none": return "none";
    case "horizontal": return "(x: none)";
    case "custom": return isStroke(m.strokeCustom) ? norm(m.strokeCustom) : null;
  }
}

/** Escape brackets only when they would unbalance the content block. */
function cellBody(text: string): string {
  let depth = 0, ok = true;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "\\") { i++; continue; }
    if (ch === "[") depth++;
    else if (ch === "]" && --depth < 0) { ok = false; break; }
  }
  if (ok && depth === 0) return text;
  return text.replace(/(\\.)|([[\]])/g, (all, esc: string | undefined, br: string | undefined) => esc ?? `\\${br}`);
}

const ruleArgs = (axis: "x" | "y", l: Rule) => `${axis}: ${l.at}${l.stroke ? `, stroke: ${norm(l.stroke)}` : ""}`;

/** Typst source for the table (with a leading `#`), optionally wrapped in a figure. */
export function buildTable(m: TableModel, opts: { hash?: boolean } = {}): string {
  const hash = opts.hash ?? true;
  const cols = colCount(m);
  const ind = m.figure ? "    " : "  ";
  const lines: string[] = [];
  const allAuto = m.cols.every((c) => !c.width.trim() || c.width.trim() === "auto");
  lines.push(`columns: ${allAuto ? cols : `(${m.cols.map((c) => (isSize(c.width) ? c.width.trim() : "auto")).join(", ")})`},`);
  const aligns = m.cols.map((c) => c.align);
  if (aligns.some((a) => a !== "auto")) lines.push(`align: ${aligns.every((a) => a === aligns[0]) ? aligns[0] : `(${aligns.join(", ")})`},`);
  const stroke = strokeExpr(m);
  if (stroke) lines.push(`stroke: ${stroke},`);
  const fill = fillExpr(m);
  if (fill) lines.push(`fill: ${fill},`);
  if (m.inset.trim() && isLength(m.inset)) lines.push(`inset: ${m.inset.trim()},`);
  if (m.gutter.trim() && isLength(m.gutter)) lines.push(`gutter: ${m.gutter.trim()},`);
  for (const v of [...m.vlines].sort((a, b) => a.at - b.at)) lines.push(`table.vline(${ruleArgs("x", v)}),`);

  const hl = (y: number) => m.hlines.filter((l) => l.at === y).forEach((l) => lines.push(`table.hline(${ruleArgs("y", l)}),`));
  const cell = (c: Cell, head: boolean) => {
    const args: string[] = [];
    if (c.colspan > 1) args.push(`colspan: ${c.colspan}`);
    if (c.rowspan > 1) args.push(`rowspan: ${c.rowspan}`);
    if (c.align) args.push(`align: ${c.align}`);
    if (c.fill && isColor(c.fill)) args.push(`fill: ${c.fill.trim()}`);
    const body = cellBody(head && m.boldHeader && c.text.trim() ? `*${c.text.trim()}*` : c.text);
    return args.length ? `table.cell(${args.join(", ")})[${body}]` : `[${body}]`;
  };
  const rowCells = (r: number, head: boolean) => (m.grid[r] ?? []).filter((c): c is Cell => !!c).map((c) => cell(c, head));

  const H = Math.min(m.headerRows, rowCount(m));
  hl(0);
  if (H > 0) {
    const rows = Array.from({ length: H }, (_, r) => rowCells(r, true).join(", ")).filter(Boolean);
    lines.push(rows.length === 1 ? `table.header(${rows[0]}),` : `table.header(\n${rows.map((r) => `${ind}  ${r},`).join("\n")}\n${ind}),`);
  }
  for (let r = H; r < rowCount(m); r++) {
    if (r > 0) hl(r);
    const cells = rowCells(r, false);
    if (cells.length) lines.push(`${cells.join(", ")},`);
  }
  if (rowCount(m) > 0) hl(rowCount(m));

  const table = `table(\n${lines.map((l) => ind + l).join("\n")}\n${m.figure ? "  " : ""})`;
  if (!m.figure) return `${hash ? "#" : ""}${table}`;
  const cap = m.figure.caption.trim();
  const label = m.figure.label.trim();
  return `${hash ? "#" : ""}figure(\n  ${table},${cap ? `\n  caption: [${cellBody(cap)}],` : ""}\n)${label ? ` <${label}>` : ""}`;
}

/* ------------------------------------------------------------------ parser */

/**
 * Index of the bracket closing the one at `open`, or -1. Code mode knows strings; content mode knows escapes and raw
 * text. Comments in code are rejected (-2) because the builder could not keep them.
 */
export function matchClose(s: string, open: number): number {
  const pairs: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
  const stack: string[] = [s[open]!];
  for (let i = open + 1; i < s.length; i++) {
    const ch = s[i]!;
    const top = stack[stack.length - 1]!;
    if (top === "[") { // markup
      if (ch === "\\") { i++; continue; }
      if (ch === "`") { const run = /^`+/.exec(s.slice(i))![0]; const end = s.indexOf(run, i + run.length); if (end < 0) return -1; i = end + run.length - 1; continue; }
      if (ch === "[") stack.push("[");
      else if (ch === "]") { stack.pop(); if (!stack.length) return i; }
      continue;
    }
    if (ch === '"') { for (i++; i < s.length && s[i] !== '"'; i++) if (s[i] === "\\") i++; if (i >= s.length) return -1; continue; }
    if (ch === "/" && (s[i + 1] === "/" || s[i + 1] === "*")) return -2;
    if (ch in pairs) stack.push(ch);
    else if (ch === ")" || ch === "]" || ch === "}") {
      if (pairs[top] !== ch) return -1;
      stack.pop();
      if (!stack.length) return i;
    }
  }
  return -1;
}

/** Split call arguments at top-level commas. Null on unbalanced input or comments. */
export function splitArgs(s: string): string[] | null {
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === '"') { for (i++; i < s.length && s[i] !== '"'; i++) if (s[i] === "\\") i++; if (i >= s.length) return null; continue; }
    if (ch === "/" && (s[i + 1] === "/" || s[i + 1] === "*")) return null;
    if (ch === "(" || ch === "[" || ch === "{") { const end = matchClose(s, i); if (end < 0) return null; i = end; continue; }
    if (ch === ")" || ch === "]" || ch === "}") return null;
    if (ch === ",") { out.push(s.slice(start, i).trim()); start = i + 1; }
  }
  const last = s.slice(start).trim();
  if (last) out.push(last);
  if (out.some((a) => !a)) return null; // `,,`
  return out;
}

/** `name(args)` (optionally followed by one trailing content block) → parts, or null. */
function callParts(item: string, name: string): { args: string[]; body: string | null } | null {
  const m = new RegExp(`^${name.replace(".", "\\.")}\\s*\\(`).exec(item);
  if (!m) return null;
  const open = m[0].length - 1;
  const close = matchClose(item, open);
  if (close < 0) return null;
  const args = splitArgs(item.slice(open + 1, close));
  if (!args) return null;
  const rest = item.slice(close + 1).trim();
  if (!rest) return { args, body: null };
  if (rest[0] !== "[" || matchClose(rest, 0) !== rest.length - 1) return null;
  return { args, body: rest.slice(1, -1) };
}

const isContent = (a: string) => a.startsWith("[") && matchClose(a, 0) === a.length - 1;
const named = (a: string) => /^([a-z][a-z-]*)\s*:\s*([\s\S]+)$/.exec(a);

function parseRule(args: string[], axis: "x" | "y"): { at: number | null; stroke?: string } | null {
  let at: number | null = null, stroke: string | undefined;
  for (const a of args) {
    const kv = named(a);
    if (!kv) return null;
    if (kv[1] === axis && /^\d+$/.test(kv[2]!.trim())) at = Number(kv[2]);
    else if (kv[1] === "stroke" && isStroke(kv[2]!)) stroke = norm(kv[2]!);
    else return null;
  }
  return { at, stroke };
}

function parseCellItem(item: string): Cell | null {
  if (isContent(item)) return emptyCell(item.slice(1, -1));
  const call = callParts(item, "table.cell");
  if (!call) return null;
  const cell = emptyCell();
  let body = call.body;
  for (const a of call.args) {
    const kv = named(a);
    if (!kv) { if (body === null && isContent(a)) { body = a.slice(1, -1); continue; } return null; }
    const v = kv[2]!.trim();
    if ((kv[1] === "colspan" || kv[1] === "rowspan") && /^[1-9]\d*$/.test(v)) cell[kv[1]] = Number(v);
    else if (kv[1] === "align" && /^(left|center|right)$/.test(v)) cell.align = v as CellAlign;
    else if (kv[1] === "fill" && isColor(v)) cell.fill = v;
    else return null;
  }
  if (body === null) return null;
  cell.text = body;
  return cell;
}

function parseFill(v: string): { preset: FillPreset } | null {
  const s = norm(v);
  const esc = (x: string) => x.replace(/[()[\]{}.+*?^$|\\]/g, "\\$&");
  const H = String.raw`(\d+)`, HF = esc(HEADER_FILL), SF = esc(STRIPE_FILL);
  if (new RegExp(`^\\(_, y\\) => if y < ${H} \\{ ${HF} \\}$`).test(s)) return { preset: "header" };
  if (new RegExp(`^\\(_, y\\) => if calc\\.odd\\(y\\) \\{ ${SF} \\}$`).test(s)) return { preset: "striped" };
  if (new RegExp(`^\\(_, y\\) => if y < ${H} \\{ ${HF} \\} else if calc\\.odd\\(y\\) \\{ ${SF} \\}$`).test(s)) return { preset: "header-striped" };
  return null;
}

function parseStroke(v: string): { preset: StrokePreset; custom: string } | null {
  const s = norm(v);
  if (s === "none") return { preset: "none", custom: "" };
  if (s === "0.5pt") return { preset: "thin", custom: "" };
  if (/^\(x: none\)$/.test(s)) return { preset: "horizontal", custom: "" };
  if (isStroke(s)) return { preset: "custom", custom: s };
  return null;
}

/** Places cells with Typst's auto-placement (row-major, skipping slots taken by earlier spans). */
class Placer {
  occupied: boolean[][] = [];
  rects: Rect[] = [];
  r = 0; c = 0;
  constructor(readonly cols: number) {}
  private taken(r: number, c: number) { return !!this.occupied[r]?.[c]; }
  private advance() { while (this.taken(this.r, this.c)) { this.c++; if (this.c >= this.cols) { this.c = 0; this.r++; } } }
  place(cell: Cell): boolean {
    this.advance();
    if (cell.colspan > this.cols - this.c) return false;
    for (let y = 0; y < cell.rowspan; y++) for (let x = 0; x < cell.colspan; x++) if (this.taken(this.r + y, this.c + x)) return false;
    for (let y = 0; y < cell.rowspan; y++) { const row = (this.occupied[this.r + y] ??= []); for (let x = 0; x < cell.colspan; x++) row[this.c + x] = true; }
    this.rects.push({ r: this.r, c: this.c, rs: cell.rowspan, cs: cell.colspan, cell });
    return true;
  }
  /** Row index an un-positioned rule would land on (below the last placed cell). */
  lineHere(): number { this.advance(); return this.c === 0 ? this.r : this.r + 1; }
  atRowStart(): boolean { this.advance(); return this.c === 0; }
  rows(): number { return Math.max(this.occupied.length, ...this.rects.map((x) => x.r + x.rs)); }
}

/** Parse `table(...)` source (without `#`). Null when anything is not understood. */
export function parseTable(src: string): TableModel | null {
  const call = callParts(src.trim(), "table");
  if (!call || call.body !== null) return null;
  const m = newTable(1, 1, false);
  m.cols = [];
  let alignSpec: string | null = null;
  const items: string[] = [];
  for (const a of call.args) {
    const kv = named(a);
    if (!kv) { items.push(a); continue; }
    const key = kv[1]!, v = kv[2]!.trim();
    if (key === "columns") {
      if (/^[1-9]\d*$/.test(v)) m.cols = Array.from({ length: Number(v) }, () => ({ align: "auto" as ColAlign, width: "auto" }));
      else if (v.startsWith("(") && matchClose(v, 0) === v.length - 1) {
        const sizes = splitArgs(v.slice(1, -1));
        if (!sizes?.length || !sizes.every(isSize)) return null;
        m.cols = sizes.map((w) => ({ align: "auto" as ColAlign, width: w.trim() }));
      } else if (isSize(v)) m.cols = [{ align: "auto", width: v }];
      else return null;
    } else if (key === "align") alignSpec = v;
    else if (key === "stroke") { const s = parseStroke(v); if (!s) return null; m.stroke = s.preset; if (s.preset === "custom") m.strokeCustom = s.custom; }
    else if (key === "fill") { const f = parseFill(v); if (!f) return null; m.fill = f.preset; }
    else if (key === "inset" && isLength(v)) m.inset = v;
    else if (key === "gutter" && isLength(v)) m.gutter = v;
    else return null;
  }
  if (!m.cols.length) m.cols = [{ align: "auto", width: "auto" }];
  const cols = m.cols.length;
  if (alignSpec !== null) {
    const ok = (x: string) => /^(auto|left|center|right)$/.test(x.trim());
    if (ok(alignSpec)) m.cols.forEach((c) => (c.align = alignSpec!.trim() as ColAlign));
    else if (alignSpec.startsWith("(") && matchClose(alignSpec, 0) === alignSpec.length - 1) {
      const list = splitArgs(alignSpec.slice(1, -1));
      if (!list || list.length !== cols || !list.every(ok)) return null;
      list.forEach((x, i) => (m.cols[i]!.align = x.trim() as ColAlign));
    } else return null;
  }

  const placer = new Placer(cols);
  const headerTexts: Cell[] = [];
  let headerRows = 0, seenCell = false;
  for (const item of items) {
    const hl = callParts(item, "table.hline");
    if (hl) {
      if (hl.body !== null) return null;
      const r = parseRule(hl.args, "y");
      if (!r) return null;
      m.hlines.push({ at: r.at ?? placer.lineHere(), ...(r.stroke ? { stroke: r.stroke } : {}) });
      continue;
    }
    const vl = callParts(item, "table.vline");
    if (vl) {
      if (vl.body !== null) return null;
      const r = parseRule(vl.args, "x");
      if (!r || r.at === null || r.at > cols) return null;
      m.vlines.push({ at: r.at, ...(r.stroke ? { stroke: r.stroke } : {}) });
      continue;
    }
    const hd = callParts(item, "table.header");
    if (hd) {
      if (seenCell || headerRows || hd.body !== null) return null;
      for (const a of hd.args) {
        const cell = parseCellItem(a);
        if (!cell || !placer.place(cell)) return null;
        headerTexts.push(cell);
      }
      if (!placer.atRowStart()) return null;
      headerRows = placer.rows();
      if (!headerRows) return null;
      continue;
    }
    const cell = parseCellItem(item);
    if (!cell || !placer.place(cell)) return null;
    seenCell = true;
  }
  const rows = Math.max(1, placer.rows());
  if (headerRows && placer.rects.some((x) => x.r < headerRows && x.r + x.rs > headerRows)) return null;
  m.headerRows = headerRows;
  // header cells written as [*Text*] show as plain text in the form; the builder adds the stars back
  const bold = /^\*([\s\S]*)\*$/;
  const nonEmpty = headerTexts.filter((c) => c.text.trim());
  m.boldHeader = nonEmpty.length > 0 && nonEmpty.every((c) => bold.test(c.text.trim()));
  if (m.boldHeader) for (const c of nonEmpty) c.text = bold.exec(c.text.trim())![1]!;
  if (!headerRows) m.boldHeader = true;
  m.grid = fromRects(placer.rects, rows, cols);
  m.hlines = dedupe(m.hlines.filter((l) => l.at <= rows));
  return m;
}

/**
 * Parse `figure(table(...), caption: [...])` (without `#`); `label` is the trailing `<label>` if any.
 * Only `caption` is accepted besides the table.
 */
export function parseFigureTable(src: string, label = ""): TableModel | null {
  const call = callParts(src.trim(), "figure");
  if (!call || call.body !== null || !call.args.length) return null;
  const [first, ...rest] = call.args;
  const model = parseTable(first!);
  if (!model) return null;
  let caption = "";
  for (const a of rest) {
    const kv = named(a);
    if (!kv || kv[1] !== "caption" || !isContent(kv[2]!.trim())) return null;
    caption = kv[2]!.trim().slice(1, -1);
  }
  model.figure = { caption, label };
  return model;
}

/* ------------------------------------------------------------------ CSV / TSV */

/**
 * Parse spreadsheet clipboard text. Tabs win (Excel, Sheets, Numbers); otherwise comma or semicolon CSV, whichever
 * gives a consistent column count. RFC 4180 quoting: `"a, b"`, `"say ""hi"""`, embedded newlines.
 */
export function parseDelimited(text: string, delimiter?: "\t" | "," | ";"): string[][] {
  const src = text.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  if (!src) return [];
  const delim = delimiter ?? detectDelimiter(src);
  const rows: string[][] = [];
  let row: string[] = [], field = "", quoted = false, atStart = true;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') { if (src[i + 1] === '"') { field += '"'; i++; } else quoted = false; }
      else field += ch;
      continue;
    }
    if (ch === '"' && atStart) { quoted = true; atStart = false; continue; }
    if (ch === delim) { row.push(field); field = ""; atStart = true; continue; }
    if (ch === "\n") { row.push(field); rows.push(row); row = []; field = ""; atStart = true; continue; }
    field += ch; atStart = false;
  }
  row.push(field);
  rows.push(row);
  return rows.map((r) => r.map((f) => (delim === "\t" ? f : f.trim())));
}

function detectDelimiter(src: string): "\t" | "," | ";" {
  if (src.includes("\t")) return "\t";
  const score = (d: string) => {
    const counts = src.split("\n").slice(0, 20).map((l) => l.split(d).length - 1);
    return counts.every((n) => n > 0 && n === counts[0]) ? counts[0]! : 0;
  };
  return score(";") > score(",") ? ";" : ",";
}

/** Does pasted text look like a spreadsheet range (more than one cell)? */
export function looksTabular(text: string): boolean {
  const src = text.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  if (src.includes("\t")) return true;
  const lines = src.split("\n");
  if (lines.length < 2) return false;
  const rows = parseDelimited(src);
  const n = rows[0]?.length ?? 0;
  return n > 1 && rows.every((r) => r.length === n);
}
