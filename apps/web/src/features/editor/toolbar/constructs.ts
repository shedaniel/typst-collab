import { syntaxTree } from "@codemirror/language";
import type { EditorView } from "@codemirror/view";

/**
 * Finding and parsing Typst constructs around the caret, so toolbar dialogs can EDIT what is there (pre-filled) and
 * replace the exact source range. Parsers are deliberately strict: anything they cannot read safely returns null and the
 * dialog falls back to inserting new source instead of guessing.
 */
export interface Found<T> { from: number; to: number; data: T; source: string }

export interface LinkData { url: string; label: string; text: string }
export interface ImageData { path: string; width: string; alt: string }
export interface FigureData extends ImageData { caption: string; label: string }
export interface CiteData { keys: string[]; supplement: string }
export interface TableData { cols: number; cells: string[]; header: boolean; align: "left" | "center" | "right"; stroke: "default" | "none" | "thin" }
export interface EquationData { source: string; block: boolean }

type Node = { name: string; from: number; to: number; parent: Node | null };

function ancestors(view: EditorView, pos: number): Node[] {
  const out: Node[] = [];
  for (let n = syntaxTree(view.state).resolveInner(pos, -1) as unknown as Node | null; n; n = n.parent) out.push(n);
  return out;
}

/** The nearest enclosing call to `name(...)`, widened to include its leading `#`. */
function callAt(view: EditorView, name: string): { from: number; to: number; text: string } | null {
  const pos = view.state.selection.main.head;
  for (const n of ancestors(view, pos)) {
    if (n.name !== "FuncCall") continue;
    const text = view.state.sliceDoc(n.from, n.to);
    if (new RegExp(`^${name}\\s*[(\\[]`).test(text)) {
      const hash = view.state.sliceDoc(Math.max(0, n.from - 1), n.from) === "#";
      return { from: hash ? n.from - 1 : n.from, to: n.to, text };
    }
  }
  return null;
}

const unq = (s: string) => s.replace(/\\"/g, '"');
const named = (args: string, key: string): string => new RegExp(`(?:^|,)\\s*${key}\\s*:\\s*("(?:[^"\\\\]|\\\\.)*"|[^,)]+)`).exec(args)?.[1]?.trim() ?? "";

export function findLink(view: EditorView): Found<LinkData> | null {
  const call = callAt(view, "link");
  if (call) {
    const m = /^link\(\s*(?:"((?:[^"\\]|\\.)*)"|<([^>]+)>)\s*\)(?:\[([\s\S]*)\])?$/.exec(call.text);
    if (m) return { from: call.from, to: call.to, source: view.state.sliceDoc(call.from, call.to), data: { url: unq(m[1] ?? ""), label: m[2] ?? "", text: m[3] ?? "" } };
    return null;
  }
  const pos = view.state.selection.main.head;
  const bare = ancestors(view, pos).find((n) => n.name === "Link");
  if (bare) return { from: bare.from, to: bare.to, source: view.state.sliceDoc(bare.from, bare.to), data: { url: view.state.sliceDoc(bare.from, bare.to), label: "", text: "" } };
  return null;
}

export function findImage(view: EditorView): Found<ImageData> | null {
  const call = callAt(view, "image");
  if (!call) return null;
  const m = /^image\(\s*"((?:[^"\\]|\\.)*)"\s*(?:,([\s\S]*))?\)$/.exec(call.text);
  if (!m) return null;
  return { from: call.from, to: call.to, source: view.state.sliceDoc(call.from, call.to), data: { path: unq(m[1]!), width: named(m[2] ?? "", "width"), alt: unq(named(m[2] ?? "", "alt").replace(/^"|"$/g, "")) } };
}

export function findFigure(view: EditorView): Found<FigureData> | null {
  const call = callAt(view, "figure");
  if (!call) return null;
  const img = /image\(\s*"((?:[^"\\]|\\.)*)"\s*(?:,([^)]*))?\)/.exec(call.text);
  if (!img) return null;
  const cap = /caption\s*:\s*\[([\s\S]*?)\]\s*,?\s*\)$/.exec(call.text);
  let to = call.to;
  const label = /^\s*<([^>\s]+)>/.exec(view.state.sliceDoc(to, Math.min(view.state.doc.length, to + 80)));
  if (label) to += label[0].length;
  return { from: call.from, to, source: view.state.sliceDoc(call.from, to), data: { path: unq(img[1]!), width: named(img[2] ?? "", "width"), alt: "", caption: cap?.[1] ?? "", label: label?.[1] ?? "" } };
}

export function findCite(view: EditorView): Found<CiteData> | null {
  const pos = view.state.selection.main.head;
  const ref = ancestors(view, pos).find((n) => n.name === "Ref");
  if (ref) { const s = view.state.sliceDoc(ref.from, ref.to); return { from: ref.from, to: ref.to, source: s, data: { keys: [s.replace(/^@/, "")], supplement: "" } }; }
  const call = callAt(view, "cite");
  const m = call && /^cite\(\s*<([^>]+)>\s*(?:,\s*supplement\s*:\s*\[([^\]]*)\])?\s*\)$/.exec(call.text);
  return call && m ? { from: call.from, to: call.to, source: call.text, data: { keys: [m[1]!], supplement: m[2] ?? "" } } : null;
}

export function findFootnote(view: EditorView): Found<{ text: string }> | null {
  const call = callAt(view, "footnote");
  const m = call && /^footnote\[([\s\S]*)\]$/.exec(call.text);
  return call && m ? { from: call.from, to: call.to, source: call.text, data: { text: m[1]! } } : null;
}

export function findLabel(view: EditorView): Found<{ name: string; ref: boolean }> | null {
  const pos = view.state.selection.main.head;
  const n = ancestors(view, pos).find((x) => x.name === "Label" || x.name === "Ref");
  if (!n) return null;
  const s = view.state.sliceDoc(n.from, n.to);
  return { from: n.from, to: n.to, source: s, data: { name: s.replace(/^[<@]|>$/g, ""), ref: n.name === "Ref" } };
}

export function findEquation(view: EditorView): Found<EquationData> | null {
  const pos = view.state.selection.main.head;
  const n = ancestors(view, pos).find((x) => x.name === "Equation");
  if (!n) return null;
  const s = view.state.sliceDoc(n.from, n.to);
  const inner = s.slice(1, -1);
  return { from: n.from, to: n.to, source: s, data: { source: inner.trim(), block: /^\s/.test(inner) && /\s$/.test(inner) } };
}

/** Splits call arguments at top level (outside brackets and strings). Returns null on unbalanced input. */
function splitArgs(s: string): string[] | null {
  const out: string[] = [];
  let depth = 0, cur = "", str = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (str) { cur += c; if (c === "\\") cur += s[++i] ?? ""; else if (c === '"') str = false; continue; }
    if (c === '"') { str = true; cur += c; } else if ("([{".includes(c)) { depth++; cur += c; } else if (")]}".includes(c)) { depth--; cur += c; if (depth < 0) return null; }
    else if (c === "," && depth === 0) { out.push(cur.trim()); cur = ""; } else cur += c;
  }
  if (depth !== 0 || str) return null;
  if (cur.trim()) out.push(cur.trim());
  return out;
}

export function findTable(view: EditorView): Found<TableData> | null {
  const call = callAt(view, "table");
  if (!call) return null;
  const inner = call.text.replace(/^table\(/, "").replace(/\)$/, "");
  const args = splitArgs(inner);
  if (!args) return null;
  const cells: string[] = [];
  let cols = 0, header = false, align: TableData["align"] = "left", stroke: TableData["stroke"] = "default";
  for (const a of args) {
    const kv = /^([a-z-]+)\s*:\s*([\s\S]+)$/.exec(a);
    if (kv) {
      if (kv[1] === "columns") cols = /^\d+$/.test(kv[2]!) ? Number(kv[2]) : (splitArgs(kv[2]!.replace(/^\(|\)$/g, ""))?.length ?? 0);
      else if (kv[1] === "align") { if (/^(left|center|right)$/.test(kv[2]!)) align = kv[2] as TableData["align"]; else return null; }
      else if (kv[1] === "stroke") { if (kv[2] === "none") stroke = "none"; else if (/^0\.\d+pt$/.test(kv[2]!)) stroke = "thin"; else return null; }
      else return null;
      continue;
    }
    const hd = /^table\.header\(([\s\S]*)\)$/.exec(a);
    if (hd) { const hc = splitArgs(hd[1]!); if (!hc || hc.some((c) => !/^\[[\s\S]*\]$/.test(c))) return null; header = true; hc.forEach((c) => cells.push(c.slice(1, -1).replace(/^\*([\s\S]*)\*$/, "$1"))); continue; }
    if (/^\[[\s\S]*\]$/.test(a)) { cells.push(a.slice(1, -1)); continue; }
    return null; // loops, hlines, spans, …: not safe to round-trip
  }
  if (!cols || cells.length % cols) return null;
  return { from: call.from, to: call.to, source: call.text, data: { cols, cells, header, align, stroke } };
}

/* ---- source builders (used for the live previews and for insertion) ---- */

const q = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

export const buildLink = (d: LinkData) => `#link(${d.label ? `<${d.label}>` : q(d.url)})${d.text ? `[${d.text}]` : ""}`;

export const buildImage = (d: ImageData) => `#image(${q(d.path)}${d.width ? `, width: ${d.width}` : ""}${d.alt ? `, alt: ${q(d.alt)}` : ""})`;

export function buildFigure(d: FigureData) {
  const img = `image(${q(d.path)}${d.width ? `, width: ${d.width}` : ""}${d.alt ? `, alt: ${q(d.alt)}` : ""})`;
  return `#figure(\n  ${img},${d.caption ? `\n  caption: [${d.caption}],` : ""}\n)${d.label ? ` <${d.label}>` : ""}`;
}

export const buildCite = (d: CiteData) => (d.keys.length === 1 && !d.supplement ? `@${d.keys[0]}` : d.keys.map((k, i) => `#cite(<${k}>${i === d.keys.length - 1 && d.supplement ? `, supplement: [${d.supplement}]` : ""})`).join(" "));

export const buildEquation = (d: EquationData) => (d.block ? `$ ${d.source} $` : `$${d.source}$`);

export function buildTable(d: TableData): string {
  const rows: string[][] = [];
  for (let i = 0; i < d.cells.length; i += d.cols) rows.push(d.cells.slice(i, i + d.cols));
  const cell = (c: string) => `[${c}]`;
  const lines = rows.map((r, i) => (d.header && i === 0 ? `  table.header(${r.map((c) => cell(`*${c}*`)).join(", ")}),` : `  ${r.map(cell).join(", ")},`));
  const opts = [`columns: ${d.cols}`, d.align !== "left" ? `align: ${d.align}` : "", d.stroke === "none" ? "stroke: none" : d.stroke === "thin" ? "stroke: 0.5pt" : ""].filter(Boolean);
  return `#table(\n  ${opts.join(", ")},\n${lines.join("\n")}\n)`;
}

/** Small LaTeX -> Typst math converter for the common cases (fractions, roots, scripts, Greek, big operators). */
export function latexToTypst(src: string): string {
  let s = src.trim().replace(/^\$\$?|\$\$?$/g, "").trim();
  for (let i = 0; i < 4; i++) {
    s = s.replace(/\\d?frac\{([^{}]*)\}\{([^{}]*)\}/g, "frac($1, $2)").replace(/\\sqrt\[(\d+)\]\{([^{}]*)\}/g, "root($1, $2)").replace(/\\sqrt\{([^{}]*)\}/g, "sqrt($1)");
  }
  s = s.replace(/\\left|\\right/g, "").replace(/\\(sum|int|prod|lim|infty|partial|nabla|cdot|times|leq|geq|neq|approx|to|rightarrow|Rightarrow|in|forall|exists|pm)\b/g, (_, w: string) => ({ int: "integral", infty: "infinity", leq: "<=", geq: ">=", neq: "!=", to: "->", rightarrow: "->", Rightarrow: "=>", cdot: "dot", times: "times", pm: "plus.minus", in: "in" } as Record<string, string>)[w] ?? w);
  s = s.replace(/\\(alpha|beta|gamma|delta|epsilon|zeta|eta|theta|lambda|mu|nu|xi|pi|rho|sigma|tau|phi|chi|psi|omega|Gamma|Delta|Theta|Lambda|Pi|Sigma|Phi|Psi|Omega)\b/g, "$1");
  s = s.replace(/\^\{([^{}]*)\}/g, "^($1)").replace(/_\{([^{}]*)\}/g, "_($1)").replace(/\\text\{([^{}]*)\}/g, '"$1"').replace(/\\,|\;|\\!/g, " ").replace(/\\\\/g, " \\ ").replace(/\{|\}/g, "");
  return s.replace(/\s+/g, " ").trim();
}
