import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlignCenter, AlignLeft, AlignRight, Columns2PlusLeft, Columns2PlusRight, Columns3, Grid3x3, Rows2PlusBottom, Rows2PlusTop, Rows3, TableCellsMerge, TableCellsSplit, TextAlignJustify,
} from "lucide-react";
import { Tip } from "~/ui/Tooltip";
import { editorBridge } from "~/features/editor/bridge";
import { applySource, useToolDialog } from "~/features/editor/toolbar/dialogStore";
import {
  booktabs, buildTable, canSplit, colCount, deleteCol, deleteRow, expandRange, insertCol, insertRow, isBooktabs, isColor, isSize, isStroke, merge, mergeBlocker, newTable,
  parseDelimited, pasteRows, rowCount, split, tableFromRows, toRects, type CellAlign, type ColAlign, type FillPreset, type Range, type TableModel,
} from "./tableModel";
import { unparsedTableEnd } from "./findTable";
import "./tables.css";

const PICK_ROWS = 8, PICK_COLS = 10;

type LinesChoice = "default" | "thin" | "horizontal" | "booktabs" | "none" | "custom";
const LINES: { id: LinesChoice; label: string }[] = [
  { id: "default", label: "Grid lines" }, { id: "thin", label: "Thin grid" }, { id: "horizontal", label: "Horizontal only" },
  { id: "booktabs", label: "Booktabs" }, { id: "none", label: "No lines" }, { id: "custom", label: "Custom stroke…" },
];
const FILLS: { id: FillPreset; label: string }[] = [
  { id: "none", label: "No shading" }, { id: "header", label: "Shaded header" }, { id: "striped", label: "Striped rows" }, { id: "header-striped", label: "Header + stripes" },
];
const CELL_FILLS = [{ v: "", label: "No fill" }, { v: "luma(235)", label: "Light gray" }, { v: "yellow.lighten(60%)", label: "Yellow" }, { v: "green.lighten(80%)", label: "Green" }, { v: "blue.lighten(80%)", label: "Blue" }, { v: "red.lighten(80%)", label: "Red" }];
const ALIGN_ICON: Record<ColAlign, ReactNode> = { auto: <TextAlignJustify size={13} />, left: <AlignLeft size={13} />, center: <AlignCenter size={13} />, right: <AlignRight size={13} /> };
const NEXT_ALIGN: Record<ColAlign, ColAlign> = { auto: "left", left: "center", center: "right", right: "auto" };
const ALIGN_NAME: Record<ColAlign, string> = { auto: "Default", left: "Left", center: "Center", right: "Right" };

const linesOf = (m: TableModel): LinesChoice => (isBooktabs(m) ? "booktabs" : m.stroke);
const key = (r: number, c: number) => `${r},${c}`;
const one = (r: number, c: number): Range => ({ r1: r, c1: c, r2: r, c2: c });

/** Size picker: hover (or arrow keys) to choose rows × columns, like a word processor. Paste spreadsheet cells here too. */
function SizePicker({ onPick, onPaste }: { onPick(rows: number, cols: number): void; onPaste(text: string): void }) {
  const [at, setAt] = useState({ r: 2, c: 2 });
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  const onKey = (e: React.KeyboardEvent) => {
    const d = { ArrowRight: [0, 1], ArrowLeft: [0, -1], ArrowDown: [1, 0], ArrowUp: [-1, 0] }[e.key];
    if (d) { e.preventDefault(); setAt((p) => ({ r: Math.max(0, Math.min(PICK_ROWS - 1, p.r + d[0]!)), c: Math.max(0, Math.min(PICK_COLS - 1, p.c + d[1]!)) })); }
    else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onPick(at.r + 1, at.c + 1); }
  };
  return (
    <div className="tb-pick">
      <div
        ref={ref} className="tb-pick__grid" role="grid" tabIndex={0} aria-label={`Table size: ${at.r + 1} rows by ${at.c + 1} columns. Arrow keys change it, Enter inserts. You can also paste cells from a spreadsheet.`}
        onKeyDown={onKey} onPaste={(e) => { const t = e.clipboardData.getData("text"); if (t.trim()) { e.preventDefault(); onPaste(t); } }}
        style={{ gridTemplateColumns: `repeat(${PICK_COLS}, 1fr)` }}
      >
        {Array.from({ length: PICK_ROWS * PICK_COLS }, (_, i) => {
          const r = Math.floor(i / PICK_COLS), c = i % PICK_COLS;
          const on = r <= at.r && c <= at.c;
          return <span key={i} role="gridcell" aria-selected={on} className={`tb-pick__cell${on ? " is-on" : ""}${r === 0 && on ? " is-head" : ""}`} onPointerEnter={() => setAt({ r, c })} onClick={() => onPick(r + 1, c + 1)} />;
        })}
      </div>
      <div className="tb-pick__side">
        <div className="tb-pick__size tnum" aria-live="polite"><strong>{at.r + 1}</strong> × <strong>{at.c + 1}</strong></div>
        <div className="tb-pick__unit">rows × columns</div>
        <p className="tb-pick__hint">Click a size, or use the arrow keys and <kbd className="kbd">Enter</kbd>.</p>
        <p className="tb-pick__hint">Have the data already? Paste cells from Excel, Sheets or a CSV file here.</p>
      </div>
    </div>
  );
}

function IconTool({ label, onClick, disabled, children, danger, desc }: { label: string; onClick(): void; disabled?: boolean; children: ReactNode; danger?: boolean; desc?: string }) {
  return (
    <Tip label={label} desc={desc}>
      <button type="button" className={`icon-btn icon-btn--sm tb-tool${danger ? " tb-tool--danger" : ""}`} aria-label={label} aria-disabled={disabled || undefined} onClick={() => { if (!disabled) onClick(); }}>{children}</button>
    </Tip>
  );
}

export function TableForm() {
  const { found, fallback, close } = useToolDialog();
  const initial = found?.data as TableModel | undefined;
  const [model, setModel] = useState<TableModel>(() => initial ?? newTable(3, 3));
  const [picking, setPicking] = useState(!initial);
  const [sel, setSel] = useState<Range>(one(initial && initial.headerRows < rowCount(initial) ? initial.headerRows : 0, 0));
  const [focusReq, setFocusReq] = useState<{ r: number; c: number; n: number } | null>(null);
  const inputs = useRef(new Map<string, HTMLInputElement>());
  const dragging = useRef(false);

  const rows = rowCount(model), cols = colCount(model);
  const rects = useMemo(() => toRects(model.grid), [model.grid]);
  const range = expandRange(model.grid, sel);
  const multi = range.r1 !== range.r2 || range.c1 !== range.c2;
  const blocker = mergeBlocker(model, sel);
  const splittable = canSplit(model, sel);
  const focused = rects.find((x) => sel.r2 >= x.r && sel.r2 < x.r + x.rs && sel.c2 >= x.c && sel.c2 < x.c + x.cs) ?? rects[0]!;
  const code = buildTable(model);
  const lines = linesOf(model);

  useEffect(() => {
    if (!focusReq) return;
    const anchor = rects.find((x) => focusReq.r >= x.r && focusReq.r < x.r + x.rs && focusReq.c >= x.c && focusReq.c < x.c + x.cs);
    if (anchor) inputs.current.get(key(anchor.r, anchor.c))?.focus();
  }, [focusReq, rects]);
  // when editing, land in the cell grid rather than on the first option select (the dialog focuses that first)
  useEffect(() => {
    if (picking) return;
    const t = window.setTimeout(() => setFocusReq({ r: sel.r2, c: sel.c2, n: Date.now() }), 60);
    return () => window.clearTimeout(t);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const up = () => { dragging.current = false; }; window.addEventListener("pointerup", up); return () => window.removeEventListener("pointerup", up); }, []);

  const go = (r: number, c: number, extend = false) => {
    r = Math.max(0, Math.min(rows - 1, r)); c = Math.max(0, Math.min(cols - 1, c));
    setSel((s) => (extend ? { ...s, r2: r, c2: c } : one(r, c)));
    setFocusReq({ r, c, n: Date.now() });
  };
  const update = (next: TableModel, focus?: { r: number; c: number }) => {
    setModel(next);
    if (focus) { setSel(one(focus.r, focus.c)); setFocusReq({ ...focus, n: Date.now() }); }
  };
  const setCellText = (r: number, c: number, text: string) => setModel((m) => ({ ...m, grid: m.grid.map((row, y) => row.map((cell, x) => (y === r && x === c && cell ? { ...cell, text } : cell))) }));

  const start = (r: number, c: number, header = true) => { setModel((m) => { const n = newTable(r, c, header); n.figure = m.figure; return n; }); setPicking(false); setSel(one(header && r > 1 ? 1 : 0, 0)); setFocusReq({ r: header && r > 1 ? 1 : 0, c: 0, n: Date.now() }); };
  const startFromPaste = (text: string) => {
    const data = parseDelimited(text);
    if (!data.length) return;
    const t = tableFromRows(data, data.length > 1);
    t.figure = model.figure;
    setModel(t); setPicking(false); setSel(one(0, 0)); setFocusReq({ r: 0, c: 0, n: Date.now() });
  };

  const onCellKey = (e: React.KeyboardEvent<HTMLInputElement>, r: number, c: number, rs: number, cs: number) => {
    const el = e.currentTarget;
    const atStart = el.selectionStart === 0 && el.selectionEnd === 0;
    const atEnd = el.selectionStart === el.value.length && el.selectionEnd === el.value.length;
    const ordered = [...rects].sort((a, b) => a.r - b.r || a.c - b.c);
    const idx = ordered.findIndex((x) => x.r === r && x.c === c);
    if (e.key === "Tab") {
      e.preventDefault();
      const next = ordered[idx + (e.shiftKey ? -1 : 1)];
      if (next) go(next.r, next.c);
      else if (!e.shiftKey) update(insertRow(model, rows), { r: rows, c: 0 });
    } else if (e.key === "Enter") { e.preventDefault(); if (r + rs < rows) go(r + rs, c); else update(insertRow(model, rows), { r: rows, c }); }
    else if (e.key === "ArrowDown") { e.preventDefault(); go(e.shiftKey ? sel.r2 + 1 : r + rs, e.shiftKey ? sel.c2 : c, e.shiftKey); }
    else if (e.key === "ArrowUp") { e.preventDefault(); go(e.shiftKey ? sel.r2 - 1 : r - 1, e.shiftKey ? sel.c2 : c, e.shiftKey); }
    else if (e.key === "ArrowRight" && (atEnd || e.shiftKey && atEnd)) { e.preventDefault(); go(e.shiftKey ? sel.r2 : r, e.shiftKey ? sel.c2 + 1 : c + cs, e.shiftKey); }
    else if (e.key === "ArrowLeft" && atStart) { e.preventDefault(); go(e.shiftKey ? sel.r2 : r, e.shiftKey ? sel.c2 - 1 : c - 1, e.shiftKey); }
  };
  const onCellPaste = (e: React.ClipboardEvent, r: number, c: number) => {
    const t = e.clipboardData.getData("text");
    if (!/[\t\n]/.test(t.replace(/\r?\n$/, ""))) return;
    e.preventDefault();
    const data = parseDelimited(t);
    update(pasteRows(model, r, c, data), { r, c });
    setSel({ r1: r, c1: c, r2: r + data.length - 1, c2: c + Math.max(...data.map((d) => d.length)) - 1 });
  };

  const setLines = (v: LinesChoice) => {
    if (v === "booktabs") { setModel((m) => booktabs(m)); return; }
    setModel((m) => ({ ...m, stroke: v, hlines: isBooktabs(m) ? [] : m.hlines }));
  };
  const setHeaderRows = (n: number) => setModel((m) => {
    const blocked = toRects(m.grid).some((x) => x.r < n && x.r + x.rs > n);
    const next = { ...m, headerRows: blocked ? m.headerRows : n };
    return isBooktabs(m) ? booktabs(next) : next;
  });
  const ruleUnderHeader = model.headerRows > 0 && model.hlines.some((l) => l.at === model.headerRows);
  const toggleRuleUnderHeader = () => setModel((m) => ({ ...m, hlines: ruleUnderHeader ? m.hlines.filter((l) => l.at !== m.headerRows) : [...m.hlines, { at: m.headerRows }] }));
  const toggleVline = (at: number) => setModel((m) => ({ ...m, vlines: m.vlines.some((l) => l.at === at) ? m.vlines.filter((l) => l.at !== at) : [...m.vlines, { at }] }));
  const setCol = (i: number, patch: Partial<TableModel["cols"][number]>) => setModel((m) => ({ ...m, cols: m.cols.map((c, k) => (k === i ? { ...c, ...patch } : c)) }));
  const setCellProp = (patch: { align?: CellAlign | undefined; fill?: string | undefined }) => setModel((m) => ({
    ...m, grid: m.grid.map((row, y) => row.map((cell, x) => (cell && y >= range.r1 && y <= range.r2 && x >= range.c1 && x <= range.c2 ? { ...cell, ...patch } : cell))),
  }));

  const valid = (model.stroke !== "custom" || isStroke(model.strokeCustom)) && model.cols.every((c) => !c.width.trim() || isSize(c.width)) && (!model.figure?.label || /^[A-Za-z][\w:.-]*$/.test(model.figure.label));

  const submit = () => {
    const view = editorBridge.view;
    if (fallback && view) {
      const end = unparsedTableEnd(view);
      if (end != null) { applySource(`\n\n${code}`, { from: end, to: end, data: null, source: "" }); close(); return; }
    }
    applySource(code, found);
    close();
  };

  const headerCells = model.headerRows;
  const tmpl = `30px repeat(${cols}, minmax(118px, 1fr))`;

  return (
    <form className="td tb" onSubmit={(e) => { e.preventDefault(); if (valid && !picking) submit(); }}>
      {fallback && <p className="tb-note" role="status">The table under the cursor uses features this editor can’t safely rewrite, so a new table will be inserted after it.</p>}
      {picking ? (
        <SizePicker onPick={(r, c) => start(r, c)} onPaste={startFromPaste} />
      ) : (
        <div className="td__fields">
          <div className="tb-bar" role="toolbar" aria-label="Table structure">
            <div className="tb-bar__group">
              <IconTool label="Insert row above" onClick={() => update(insertRow(model, focused.r), { r: focused.r, c: focused.c })}><Rows2PlusTop size={15} /></IconTool>
              <IconTool label="Insert row below" onClick={() => update(insertRow(model, focused.r + focused.rs), { r: focused.r + focused.rs, c: focused.c })}><Rows2PlusBottom size={15} /></IconTool>
              <IconTool label="Delete row" danger disabled={rows <= 1} onClick={() => update(deleteRow(model, sel.r2), { r: Math.min(sel.r2, rows - 2), c: focused.c })}><Rows3 size={15} /></IconTool>
            </div>
            <span className="tb-bar__sep" aria-hidden="true" />
            <div className="tb-bar__group">
              <IconTool label="Insert column left" onClick={() => update(insertCol(model, focused.c), { r: focused.r, c: focused.c })}><Columns2PlusLeft size={15} /></IconTool>
              <IconTool label="Insert column right" onClick={() => update(insertCol(model, focused.c + focused.cs), { r: focused.r, c: focused.c + focused.cs })}><Columns2PlusRight size={15} /></IconTool>
              <IconTool label="Delete column" danger disabled={cols <= 1} onClick={() => update(deleteCol(model, sel.c2), { r: focused.r, c: Math.min(sel.c2, cols - 2) })}><Columns3 size={15} /></IconTool>
            </div>
            <span className="tb-bar__sep" aria-hidden="true" />
            <div className="tb-bar__group">
              <IconTool label="Merge cells" desc={blocker ?? "Shift-click or drag to select a range"} disabled={!!blocker} onClick={() => update(merge(model, sel), { r: range.r1, c: range.c1 })}><TableCellsMerge size={15} /></IconTool>
              <IconTool label="Split cells" disabled={!splittable} desc={splittable ? undefined : "Select a merged cell"} onClick={() => update(split(model, sel), { r: range.r1, c: range.c1 })}><TableCellsSplit size={15} /></IconTool>
            </div>
            <span className="tb-bar__sep" aria-hidden="true" />
            <div className="tb-bar__group">
              <IconTool label="Choose a new size" desc="Starts over with an empty grid" onClick={() => setPicking(true)}><Grid3x3 size={15} /></IconTool>
            </div>
            <span className="tb-bar__info tnum" aria-live="polite">{rows} × {cols}{multi ? ` · ${range.r2 - range.r1 + 1}×${range.c2 - range.c1 + 1} selected` : ""}</span>
          </div>

          <div className="tb-opts">
            <label className="tb-opt"><span className="field__label">Header</span>
              <select className="input td__select" value={model.headerRows} onChange={(e) => setHeaderRows(Number(e.target.value))}>
                <option value={0}>None</option>
                {Array.from({ length: Math.min(3, rows - 1) }, (_, i) => <option key={i} value={i + 1}>{i + 1} row{i ? "s" : ""}</option>)}
              </select>
            </label>
            <label className="tb-opt"><span className="field__label">Lines</span>
              <select className="input td__select" value={lines} onChange={(e) => setLines(e.target.value as LinesChoice)}>{LINES.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}</select>
            </label>
            {model.stroke === "custom" && lines === "custom" && (
              <label className="tb-opt"><span className="field__label">Stroke</span>
                <input className="input tb-opt__text td__mono" value={model.strokeCustom} onChange={(e) => setModel((m) => ({ ...m, strokeCustom: e.target.value }))} aria-invalid={!isStroke(model.strokeCustom)} spellCheck={false} placeholder="0.5pt + gray" />
              </label>
            )}
            <label className="tb-opt"><span className="field__label">Shading</span>
              <select className="input td__select" value={model.fill} onChange={(e) => setModel((m) => ({ ...m, fill: e.target.value as FillPreset }))}>{FILLS.map((f) => <option key={f.id} value={f.id} disabled={!headerCells && f.id === "header"}>{f.label}</option>)}</select>
            </label>
            {model.headerRows > 0 && lines !== "booktabs" && lines !== "horizontal" && (
              <label className="td__check tb-opt--check"><input type="checkbox" checked={ruleUnderHeader} onChange={toggleRuleUnderHeader} /> Rule under header</label>
            )}
          </div>

          <div className="tb-grid-wrap" role="group" aria-label="Cells. Paste from a spreadsheet or CSV to fill the grid; Tab moves to the next cell.">
            <div className="tb-grid" style={{ gridTemplateColumns: tmpl }}>
              <span className="tb-corner" style={{ gridRow: 1, gridColumn: 1 }} aria-hidden="true" />
              {model.cols.map((col, i) => (
                <div key={`h${i}`} className={`tb-colhead${i >= range.c1 && i <= range.c2 ? " is-sel" : ""}`} style={{ gridRow: 1, gridColumn: i + 2 }}>
                  <Tip label={`Column ${i + 1} alignment: ${ALIGN_NAME[col.align]}`} desc="Click to cycle default → left → center → right">
                    <button type="button" className="icon-btn icon-btn--sm tb-colhead__align" aria-label={`Column ${i + 1} alignment: ${ALIGN_NAME[col.align]}`} onClick={() => setCol(i, { align: NEXT_ALIGN[col.align] })}>{ALIGN_ICON[col.align]}</button>
                  </Tip>
                  <input
                    className="tb-colhead__width td__mono" value={col.width} list="tb-widths" aria-label={`Column ${i + 1} width`} title="Width: auto, 1fr, 2fr, 3cm, 25%…" spellCheck={false}
                    aria-invalid={!!col.width.trim() && !isSize(col.width)} onChange={(e) => setCol(i, { width: e.target.value })}
                  />
                  {i < cols - 1 && (
                    <Tip label={model.vlines.some((l) => l.at === i + 1) ? "Remove vertical rule" : "Add vertical rule after this column"}>
                      <button type="button" className={`tb-colhead__rule${model.vlines.some((l) => l.at === i + 1) ? " is-on" : ""}`} aria-pressed={model.vlines.some((l) => l.at === i + 1)} aria-label={`Vertical rule after column ${i + 1}`} onClick={() => toggleVline(i + 1)}><span /></button>
                    </Tip>
                  )}
                </div>
              ))}
              {Array.from({ length: rows }, (_, r) => (
                <button
                  key={`r${r}`} type="button" tabIndex={-1} className={`tb-rowhead tnum${r < headerCells ? " is-head" : ""}${r >= range.r1 && r <= range.r2 ? " is-sel" : ""}`} style={{ gridRow: r + 2, gridColumn: 1 }}
                  aria-label={`Select row ${r + 1}`} onClick={() => { setSel({ r1: r, c1: 0, r2: r, c2: cols - 1 }); setFocusReq({ r, c: 0, n: Date.now() }); }}
                >{r < headerCells ? "H" : r + 1 - headerCells}</button>
              ))}
              {rects.map((x) => {
                const inSel = multi && x.r >= range.r1 && x.r + x.rs - 1 <= range.r2 && x.c >= range.c1 && x.c + x.cs - 1 <= range.c2;
                const head = x.r < headerCells;
                const colAlign = model.cols[x.c]?.align; const align: CellAlign | undefined = x.cell.align ?? (colAlign && colAlign !== "auto" ? colAlign : undefined);
                return (
                  <div key={key(x.r, x.c)} className={`tb-cell${head ? " is-head" : ""}${inSel ? " is-sel" : ""}${x.rs > 1 || x.cs > 1 ? " is-merged" : ""}${x.cell.fill ? " has-fill" : ""}`} style={{ gridRow: `${x.r + 2} / span ${x.rs}`, gridColumn: `${x.c + 2} / span ${x.cs}` }}>
                    <input
                      ref={(el) => { if (el) inputs.current.set(key(x.r, x.c), el); else inputs.current.delete(key(x.r, x.c)); }}
                      className="tb-cell__input" value={x.cell.text} spellCheck={false}
                      aria-label={`${head ? "Header, " : ""}row ${x.r + 1}, column ${x.c + 1}${x.rs > 1 || x.cs > 1 ? `, merged ${x.rs}×${x.cs}` : ""}`}
                      style={{ textAlign: align }}
                      onChange={(e) => setCellText(x.r, x.c, e.target.value)}
                      onFocus={() => { if (!dragging.current) setSel((s) => (s.r2 >= x.r && s.r2 < x.r + x.rs && s.c2 >= x.c && s.c2 < x.c + x.cs ? s : one(x.r, x.c))); }}
                      onPointerDown={(e) => { if (e.shiftKey) { e.preventDefault(); setSel((s) => ({ ...s, r2: x.r + x.rs - 1, c2: x.c + x.cs - 1 })); return; } dragging.current = true; setSel(one(x.r, x.c)); }}
                      onPointerEnter={(e) => { if (dragging.current && e.buttons === 1) setSel((s) => ({ ...s, r2: x.r, c2: x.c })); }}
                      onKeyDown={(e) => onCellKey(e, x.r, x.c, x.rs, x.cs)}
                      onPaste={(e) => onCellPaste(e, x.r, x.c)}
                    />
                  </div>
                );
              })}
            </div>
            <datalist id="tb-widths"><option value="auto" /><option value="1fr" /><option value="2fr" /><option value="3cm" /><option value="25%" /></datalist>
          </div>

          <div className="tb-cellopts" aria-label="Selected cells">
            <span className="field__label">{multi ? "Selected cells" : `Cell ${focused.r + 1}, ${focused.c + 1}`}</span>
            <div className="segmented" role="group" aria-label="Cell alignment">
              {(["", "left", "center", "right"] as const).map((a) => (
                <button key={a || "col"} type="button" aria-pressed={(focused.cell.align ?? "") === a} onClick={() => setCellProp({ align: a || undefined })}>{a ? ALIGN_NAME[a] : "Column"}</button>
              ))}
            </div>
            <select className="input td__select" aria-label="Cell fill" value={CELL_FILLS.some((f) => f.v === (focused.cell.fill ?? "")) ? focused.cell.fill ?? "" : "__custom"} onChange={(e) => setCellProp({ fill: e.target.value || undefined })}>
              {CELL_FILLS.map((f) => <option key={f.v} value={f.v}>{f.label}</option>)}
              {focused.cell.fill && !CELL_FILLS.some((f) => f.v === focused.cell.fill) && isColor(focused.cell.fill) && <option value="__custom" disabled>{focused.cell.fill}</option>}
            </select>
            <span className="tb-cellopts__hint">Cells are Typst markup: <code>*bold*</code>, <code>$x^2$</code></span>
          </div>

          <div className="tb-figure">
            <label className="td__check"><input type="checkbox" checked={!!model.figure} onChange={(e) => setModel((m) => ({ ...m, figure: e.target.checked ? { caption: "", label: "" } : null }))} /> Place in a figure with a caption</label>
            {model.figure && (
              <div className="td__cols">
                <label className="field"><span className="field__label">Caption</span><input className="input" value={model.figure.caption} onChange={(e) => setModel((m) => ({ ...m, figure: { ...m.figure!, caption: e.target.value } }))} /></label>
                <label className="field"><span className="field__label">Label</span><input className="input" value={model.figure.label} placeholder="tab:results" spellCheck={false} aria-invalid={!!model.figure.label && !/^[A-Za-z][\w:.-]*$/.test(model.figure.label)} onChange={(e) => setModel((m) => ({ ...m, figure: { ...m.figure!, label: e.target.value.replace(/\s/g, "-") } }))} /><span className="field__hint">Reference it with @label</span></label>
              </div>
            )}
          </div>
        </div>
      )}
      {!picking && <div className="td__preview"><div className="td__preview-label">Typst</div><pre className="td__code" aria-label="Resulting source"><code>{code}</code></pre></div>}
      <div className="td__foot">
        {picking && initial && <button type="button" className="btn btn--ghost tb-foot-left" onClick={() => setPicking(false)}>Back to the table</button>}
        <button type="button" className="btn" onClick={close}>Cancel</button>
        {picking
          ? <button type="button" className="btn btn--primary" onClick={() => start(3, 3)}>Start with 3 × 3</button>
          : <button type="submit" className="btn btn--primary" disabled={!valid}>{found ? "Apply" : "Insert"}</button>}
      </div>
    </form>
  );
}
