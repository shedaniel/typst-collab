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

/* Tables live in ~/features/tables (model, strict parser, builder). */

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

/* LaTeX → Typst lives in ~/features/math/latex.ts (one converter for paste, commands and the equation dialog). */
