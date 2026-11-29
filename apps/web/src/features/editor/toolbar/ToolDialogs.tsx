import { useMemo, useRef, useState, type ReactNode } from "react";
import { Minus, Plus, Upload } from "lucide-react";
import { IMAGE_EXTENSIONS, extname, getAssets, getDirs, getFiles } from "@typst-collab/shared";
import { Dialog } from "~/ui/Dialog";
import { toast } from "~/lib/toasts";
import { currentSession } from "~/features/collab/current";
import { useProjectEntries, useSession } from "~/features/collab/hooks";
import { uploadFiles } from "~/features/files/uploads";
import { useWorkspace } from "~/features/workspace/store";
import { applySource, useToolDialog } from "./dialogStore";
import {
  buildCite, buildEquation, buildFigure, buildImage, buildLink, buildTable, latexToTypst,
  type CiteData, type EquationData, type FigureData, type ImageData, type LinkData, type TableData,
} from "./constructs";
import "./dialogs.css";

const TITLES = { link: "Link", image: "Image", figure: "Figure", table: "Table", equation: "Equation", cite: "Citation", footnote: "Footnote", label: "Label and reference" } as const;

export function ToolDialogs() {
  const { kind, found, close } = useToolDialog();
  return (
    <Dialog open={kind !== null} onClose={close} title={kind ? `${found ? "Edit" : "Insert"} ${TITLES[kind].toLowerCase()}` : ""} width={kind === "table" ? 720 : 560}
      description={found ? "Editing the one under your cursor. Apply replaces it in place." : undefined}>
      {kind === "link" && <LinkForm />}
      {kind === "image" && <ImageForm figure={false} />}
      {kind === "figure" && <ImageForm figure />}
      {kind === "table" && <TableForm />}
      {kind === "equation" && <EquationForm />}
      {kind === "cite" && <CiteForm />}
      {kind === "footnote" && <FootnoteForm />}
      {kind === "label" && <LabelForm />}
    </Dialog>
  );
}

function Shell({ code, children, onSubmit, valid = true }: { code: string; children: ReactNode; onSubmit(): void; valid?: boolean }) {
  const { found, close } = useToolDialog();
  return (
    <form className="td" onSubmit={(e) => { e.preventDefault(); if (valid) { onSubmit(); close(); } }}>
      <div className="td__fields">{children}</div>
      <div className="td__preview"><div className="td__preview-label">Typst</div><pre className="td__code" aria-label="Resulting source"><code>{code}</code></pre></div>
      <div className="td__foot">
        <button type="button" className="btn" onClick={close}>Cancel</button>
        <button type="submit" className="btn btn--primary" disabled={!valid}>{found ? "Apply" : "Insert"}</button>
      </div>
    </form>
  );
}

const Field = ({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) => (
  <label className="field"><span className="field__label">{label}</span>{children}{hint && <span className="field__hint">{hint}</span>}</label>
);

function LinkForm() {
  const { found, selection } = useToolDialog();
  const f = found?.data as LinkData | undefined;
  const session = useSession();
  const labels = useMemo(() => { const out = new Set<string>(); getFiles(session.doc).forEach((t) => { for (const m of t.toString().matchAll(/<([A-Za-z][\w:.-]*)>/g)) out.add(m[1]!); }); return [...out].sort(); }, [session]);
  const [mode, setMode] = useState<"url" | "label">(f?.label ? "label" : "url");
  const [url, setUrl] = useState(f?.url ?? "https://");
  const [label, setLabel] = useState(f?.label ?? labels[0] ?? "");
  const [text, setText] = useState(f?.text ?? selection);
  const data: LinkData = { url, label: mode === "label" ? label : "", text };
  return (
    <Shell code={buildLink(data)} valid={mode === "url" ? /^(https?:|mailto:)/.test(url) : !!label} onSubmit={() => applySource(buildLink(data), found)}>
      <div className="segmented" role="group" aria-label="Link target"><button type="button" aria-pressed={mode === "url"} onClick={() => setMode("url")}>Web address</button><button type="button" aria-pressed={mode === "label"} onClick={() => setMode("label")} disabled={!labels.length}>Label in this project</button></div>
      <Field label="Link text" hint="Leave empty to show the address itself"><input className="input" value={text} onChange={(e) => setText(e.target.value)} autoFocus /></Field>
      {mode === "url" ? <Field label="Address" hint="http, https or mailto"><input className="input" value={url} onChange={(e) => setUrl(e.target.value)} spellCheck={false} /></Field>
        : <Field label="Label"><select className="input" value={label} onChange={(e) => setLabel(e.target.value)}>{labels.map((l) => <option key={l} value={l}>{l}</option>)}</select></Field>}
    </Shell>
  );
}

function ImageForm({ figure }: { figure: boolean }) {
  const { found } = useToolDialog();
  const f = found?.data as FigureData | undefined;
  const session = useSession();
  const entries = useProjectEntries(session);
  const images = entries.filter((e) => e.type === "asset" && IMAGE_EXTENSIONS.has(extname(e.path)));
  const file = useRef<HTMLInputElement>(null);
  const [path, setPath] = useState(f?.path ?? images[0]?.path ?? "");
  const [width, setWidth] = useState(f?.width ?? "80%");
  const [alt, setAlt] = useState(f?.alt ?? "");
  const [caption, setCaption] = useState(f?.caption ?? "");
  const [label, setLabel] = useState(f?.label ?? "");
  const data: FigureData = { path, width, alt, caption, label };
  const upload = async (files: File[]) => {
    const s = currentSession.get(); const pid = useWorkspace.getState().projectId;
    if (!s || !pid || !files.length) return;
    const taken = new Set<string>([...getFiles(s.doc).keys(), ...getAssets(s.doc).keys(), ...getDirs(s.doc).keys()]);
    const written = await uploadFiles(pid, files.map((x) => ({ file: x, path: `images/${x.name}` })), taken);
    if (written[0]) setPath(written[0]); else toast.error("Upload failed");
  };
  const code = figure ? buildFigure(data) : buildImage(data);
  return (
    <Shell code={code} valid={!!path} onSubmit={() => applySource(code, found)}>
      <Field label="Image">
        <div className="td__row">
          <select className="input" value={path} onChange={(e) => setPath(e.target.value)} autoFocus>
            {!images.some((i) => i.path === path) && path && <option value={path}>{path}</option>}
            {images.length === 0 && !path && <option value="">No images in this project</option>}
            {images.map((i) => <option key={i.path} value={i.path}>{i.path}</option>)}
          </select>
          <input ref={file} type="file" accept="image/*" hidden onChange={(e) => { const x = [...(e.target.files ?? [])]; e.target.value = ""; void upload(x); }} />
          <button type="button" className="btn" onClick={() => file.current?.click()}><Upload size={14} /> Upload</button>
        </div>
      </Field>
      <div className="td__cols">
        <Field label="Width"><input className="input" value={width} onChange={(e) => setWidth(e.target.value)} placeholder="80%  or  6cm" spellCheck={false} /></Field>
        <Field label="Alt text" hint="Read by screen readers"><input className="input" value={alt} onChange={(e) => setAlt(e.target.value)} /></Field>
      </div>
      {figure && <div className="td__cols"><Field label="Caption"><input className="input" value={caption} onChange={(e) => setCaption(e.target.value)} /></Field><Field label="Label" hint="Reference it with @label"><input className="input" value={label} onChange={(e) => setLabel(e.target.value.replace(/\s/g, "-"))} placeholder="fig:name" spellCheck={false} /></Field></div>}
    </Shell>
  );
}

function FootnoteForm() {
  const { found, selection } = useToolDialog();
  const [text, setText] = useState((found?.data as { text: string } | undefined)?.text ?? selection);
  const code = `#footnote[${text}]`;
  return <Shell code={code} valid={!!text.trim()} onSubmit={() => applySource(code, found)}><Field label="Footnote text"><textarea className="input td__area" value={text} onChange={(e) => setText(e.target.value)} autoFocus rows={3} /></Field></Shell>;
}

function LabelForm() {
  const { found } = useToolDialog();
  const f = found?.data as { name: string; ref: boolean } | undefined;
  const session = useSession();
  const labels = useMemo(() => { const out = new Set<string>(); getFiles(session.doc).forEach((t) => { for (const m of t.toString().matchAll(/<([A-Za-z][\w:.-]*)>/g)) out.add(m[1]!); }); return [...out].sort(); }, [session]);
  const [mode, setMode] = useState<"label" | "ref">(f?.ref ? "ref" : labels.length ? "ref" : "label");
  const [name, setName] = useState(f?.name ?? labels[0] ?? "");
  const code = mode === "label" ? `<${name}>` : `@${name}`;
  return (
    <Shell code={code} valid={/^[A-Za-z][\w:.-]*$/.test(name)} onSubmit={() => applySource(code, found)}>
      <div className="segmented" role="group" aria-label="Kind"><button type="button" aria-pressed={mode === "ref"} onClick={() => setMode("ref")}>Reference a label</button><button type="button" aria-pressed={mode === "label"} onClick={() => setMode("label")}>Add a label</button></div>
      {mode === "ref" && labels.length > 0 ? <Field label="Label"><select className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus>{labels.map((l) => <option key={l} value={l}>{l}</option>)}</select></Field>
        : <Field label="Label name" hint="Letters, digits, : . - _"><input className="input" value={name} onChange={(e) => setName(e.target.value.replace(/\s/g, "-"))} spellCheck={false} autoFocus /></Field>}
    </Shell>
  );
}

interface BibEntry { key: string; title: string; author: string; year: string }
function useBib(): BibEntry[] {
  const session = useSession();
  return useMemo(() => {
    const out: BibEntry[] = [];
    getFiles(session.doc).forEach((t, path) => {
      if (!path.endsWith(".bib")) return;
      for (const m of t.toString().matchAll(/@\w+\s*\{\s*([^,\s]+)\s*,([\s\S]*?)(?=\n@|\s*$)/g)) {
        const body = m[2]!;
        const get = (k: string) => new RegExp(`${k}\\s*=\\s*[{"]([^}"]*)[}"]`, "i").exec(body)?.[1]?.replace(/\s+/g, " ").trim() ?? "";
        out.push({ key: m[1]!, title: get("title"), author: get("author"), year: get("year") });
      }
    });
    return out;
  }, [session]);
}

function CiteForm() {
  const { found } = useToolDialog();
  const f = found?.data as CiteData | undefined;
  const bib = useBib();
  const [picked, setPicked] = useState<string[]>(f?.keys ?? []);
  const [supp, setSupp] = useState(f?.supplement ?? "");
  const [q, setQ] = useState("");
  const list = bib.filter((b) => `${b.key} ${b.title} ${b.author} ${b.year}`.toLowerCase().includes(q.toLowerCase()));
  const code = picked.length ? buildCite({ keys: picked, supplement: supp }) : "@key";
  return (
    <Shell code={code} valid={picked.length > 0} onSubmit={() => applySource(code, found)}>
      <Field label="Search references"><input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder={bib.length ? "Title, author, key…" : "No .bib entries in this project"} autoFocus spellCheck={false} /></Field>
      <ul className="td__list" aria-label="References">
        {list.length === 0 && <li className="td__none">Nothing matches.</li>}
        {list.map((b) => (
          <li key={b.key}><label className="td__item"><input type="checkbox" checked={picked.includes(b.key)} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, b.key] : p.filter((k) => k !== b.key)))} /><span className="td__item-main"><strong>{b.key}</strong> <span className="td__item-sub">{b.author}{b.year ? ` (${b.year})` : ""}</span><span className="td__item-title">{b.title}</span></span></label></li>
        ))}
      </ul>
      <Field label="Supplement" hint="e.g. p. 12 (uses #cite)"><input className="input" value={supp} onChange={(e) => setSupp(e.target.value)} /></Field>
    </Shell>
  );
}

function EquationForm() {
  const { found, selection } = useToolDialog();
  const f = found?.data as EquationData | undefined;
  const [src, setSrc] = useState(f?.source ?? selection);
  const [block, setBlock] = useState(f?.block ?? true);
  const [q, setQ] = useState("");
  const area = useRef<HTMLTextAreaElement>(null);
  const SYMBOLS = ["alpha", "beta", "gamma", "delta", "theta", "lambda", "mu", "pi", "sigma", "phi", "omega", "infinity", "sum", "product", "integral", "partial", "nabla", "times", "dot", "plus.minus", "<=", ">=", "!=", "approx", "->", "=>", "<->", "in", "subset", "forall", "exists", "sqrt()", "frac(a, b)", "vec(a, b)", "mat(1, 0; 0, 1)", "lim_(x -> 0)", "arrow.r.double", "angle", "degree"];
  const shown = SYMBOLS.filter((s) => s.includes(q.toLowerCase()));
  const insertSym = (s: string) => { const el = area.current; const at = el?.selectionStart ?? src.length; setSrc((x) => `${x.slice(0, at)}${s} ${x.slice(el?.selectionEnd ?? at)}`); el?.focus(); };
  const code = buildEquation({ source: src, block });
  return (
    <Shell code={code} valid={!!src.trim()} onSubmit={() => applySource(code, found)}>
      <div className="td__row">
        <div className="segmented" role="group" aria-label="Placement"><button type="button" aria-pressed={block} onClick={() => setBlock(true)}>Display</button><button type="button" aria-pressed={!block} onClick={() => setBlock(false)}>Inline</button></div>
        <button type="button" className="btn btn--sm" onClick={() => setSrc(latexToTypst(src))} title="Convert LaTeX in the box below to Typst math">Convert from LaTeX</button>
      </div>
      <Field label="Equation (Typst math)"><textarea ref={area} className="input td__area td__mono" value={src} onChange={(e) => setSrc(e.target.value)} rows={3} autoFocus spellCheck={false} placeholder="x = (-b ± sqrt(b^2 - 4 a c)) / (2 a)" /></Field>
      <Field label="Symbols"><input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search symbols" spellCheck={false} /></Field>
      <div className="td__symbols" role="group" aria-label="Symbols">{shown.map((s) => <button key={s} type="button" className="td__sym" onClick={() => insertSym(s)}>{s}</button>)}</div>
    </Shell>
  );
}

function TableForm() {
  const { found } = useToolDialog();
  const f = found?.data as TableData | undefined;
  const [cols, setCols] = useState(f?.cols ?? 3);
  const [cells, setCells] = useState<string[]>(f?.cells ?? Array.from({ length: 9 }, (_, i) => (i < 3 ? `Header ${i + 1}` : "")));
  const [header, setHeader] = useState(f?.header ?? true);
  const [align, setAlign] = useState<TableData["align"]>(f?.align ?? "left");
  const [stroke, setStroke] = useState<TableData["stroke"]>(f?.stroke ?? "default");
  const rows = Math.max(1, Math.ceil(cells.length / cols));
  const grid = Array.from({ length: rows * cols }, (_, i) => cells[i] ?? "");
  const setCell = (i: number, v: string) => setCells(grid.map((c, k) => (k === i ? v : c)));
  const resize = (r: number, c: number) => { const out: string[] = []; for (let y = 0; y < r; y++) for (let x = 0; x < c; x++) out.push(grid[y * cols + x] ?? ""); setCols(c); setCells(out); };
  const paste = (e: React.ClipboardEvent, at: number) => {
    const t = e.clipboardData.getData("text");
    if (!/[\t\n]/.test(t)) return;
    e.preventDefault();
    const lines = t.replace(/\r/g, "").replace(/\n$/, "").split("\n").map((l) => l.split(/\t|,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((c) => c.replace(/^"|"$/g, "")));
    const r0 = Math.floor(at / cols), c0 = at % cols;
    const nr = Math.max(rows, r0 + lines.length), nc = Math.max(cols, c0 + Math.max(...lines.map((l) => l.length)));
    const out: string[] = [];
    for (let y = 0; y < nr; y++) for (let x = 0; x < nc; x++) out.push(lines[y - r0]?.[x - c0] ?? (x < cols && y < rows ? grid[y * cols + x]! : ""));
    setCols(nc); setCells(out);
  };
  const data: TableData = { cols, cells: grid, header, align, stroke };
  const code = buildTable(data);
  return (
    <Shell code={code} onSubmit={() => applySource(code, found)}>
      <div className="td__row td__row--wrap">
        <span className="td__stepper"><span className="field__label">Rows</span><button type="button" className="icon-btn icon-btn--sm" aria-label="Remove row" disabled={rows <= 1} onClick={() => resize(rows - 1, cols)}><Minus size={14} /></button><span className="tnum">{rows}</span><button type="button" className="icon-btn icon-btn--sm" aria-label="Add row" onClick={() => resize(rows + 1, cols)}><Plus size={14} /></button></span>
        <span className="td__stepper"><span className="field__label">Columns</span><button type="button" className="icon-btn icon-btn--sm" aria-label="Remove column" disabled={cols <= 1} onClick={() => resize(rows, cols - 1)}><Minus size={14} /></button><span className="tnum">{cols}</span><button type="button" className="icon-btn icon-btn--sm" aria-label="Add column" onClick={() => resize(rows, cols + 1)}><Plus size={14} /></button></span>
        <label className="td__check"><input type="checkbox" checked={header} onChange={(e) => setHeader(e.target.checked)} /> Header row</label>
        <select className="input td__select" value={align} onChange={(e) => setAlign(e.target.value as TableData["align"])} aria-label="Alignment"><option value="left">Align left</option><option value="center">Align center</option><option value="right">Align right</option></select>
        <select className="input td__select" value={stroke} onChange={(e) => setStroke(e.target.value as TableData["stroke"])} aria-label="Lines"><option value="default">Default lines</option><option value="thin">Thin lines</option><option value="none">No lines</option></select>
      </div>
      <div className="td__gridwrap" role="group" aria-label="Cells. Paste from a spreadsheet or CSV to fill the grid.">
        <div className="td__grid" style={{ gridTemplateColumns: `repeat(${cols}, minmax(90px, 1fr))` }}>
          {grid.map((c, i) => <input key={i} className={`td__cell${header && i < cols ? " is-head" : ""}`} value={c} onChange={(e) => setCell(i, e.target.value)} onPaste={(e) => paste(e, i)} aria-label={`Row ${Math.floor(i / cols) + 1}, column ${(i % cols) + 1}`} style={{ textAlign: align }} />)}
        </div>
      </div>
    </Shell>
  );
}
