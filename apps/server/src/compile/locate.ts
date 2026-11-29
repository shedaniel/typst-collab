/**
 * Document index (labels, headings, references with page numbers).
 *
 * `typst query` serializes elements without locations, so the server runs a *probe*: a tiny Typst source passed on stdin
 * (`typst query -`, nothing is written to the workspace and collaborators never see it) that `#include`s the project's main file
 * (identical layout: verified byte-identical PDF) and then, in a `#context`, emits one `metadata` with the page number
 * (`location().page()`, physical 1-based page as in the PDF / render_page), numbering and caption of every heading, every labelled
 * element and every reference. File:line positions come from scanning the sources (Typst does not expose spans to queries).
 */
import type { DocumentIndex } from "../context";

export const PROBE_LABEL = "__tc_probe";
const MAX_LABELS = 2000;
const LABEL_CHARS = "[\\p{L}\\p{N}_][\\p{L}\\p{N}_:.\\-]*";
const LABEL_RE = new RegExp(`<(${LABEL_CHARS})>`, "gu");
const REF_RE = new RegExp(`(?<![\\p{L}\\p{N}_.@\\\\])@(${LABEL_CHARS})`, "gu");

/** Strip markup to compare heading text between source and document. */
const norm = (s: string) => s.toLowerCase().replace(/<[^>]*>\s*$/, "").replace(/[^\p{L}\p{N}]+/gu, "");

export interface SourceScan {
  /** First definition `<label>` per label. */
  defs: Map<string, { file: string; line: number }>;
  refs: Map<string, { file: string; line: number }[]>;
  headings: { file: string; line: number; level: number; key: string; label: string | null }[];
}

/** Find label definitions, `@ref` uses and markup headings in the project's .typ sources (best effort, comments skipped). */
export function scanSources(files: Record<string, string>): SourceScan {
  const defs = new Map<string, { file: string; line: number }>();
  const refs = new Map<string, { file: string; line: number }[]>();
  const headings: SourceScan["headings"] = [];
  for (const [file, text] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) {
    if (!file.endsWith(".typ")) continue;
    let inRaw = false;
    text.split("\n").forEach((raw, i) => {
      const line = i + 1;
      if (/^\s*```/.test(raw)) { inRaw = !inRaw; return; }
      if (inRaw) return;
      const code = raw.replace(/(^|[^:])\/\/.*$/, "$1"); // drop line comments (but keep URLs like https://)
      for (const m of code.matchAll(LABEL_RE)) {
        const before = code.slice(0, m.index).trimEnd();
        if (/[(,:]$/.test(before)) { push(refs, m[1]!, { file, line }); continue; } // ref(<x>), cite(<x>), key: <x>
        if (!defs.has(m[1]!)) defs.set(m[1]!, { file, line });
      }
      for (const m of code.matchAll(REF_RE)) {
        const name = m[1]!.replace(/[.:]+$/, "");
        if (code[m.index! + m[0].length] === "/" || !name) continue; // "@preview/pkg"
        push(refs, name, { file, line });
      }
      const h = /^\s*(=+)\s+(.*)$/.exec(code);
      if (h) headings.push({ file, line, level: h[1]!.length, key: norm(h[2]!), label: /<([^>]+)>\s*$/.exec(h[2]!)?.[1] ?? null });
    });
  }
  return { defs, refs, headings };
}
function push<T>(m: Map<string, T[]>, k: string, v: T) { const a = m.get(k); if (a) a.push(v); else m.set(k, [v]); }

const typstString = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

/** Probe source for `typst query - "<__tc_probe>" --field value --one`. `main` is a normalized project path. */
export function buildProbe(main: string, labels: string[]): string {
  const list = labels.slice(0, MAX_LABELS).map(typstString).join(", ");
  return `#include ${typstString(`/${main}`)}
#let __tc_num(e) = {
  let f = e.func()
  if not e.has("numbering") or e.numbering == none { return none }
  let c = if f == heading { counter(heading) } else if f == figure { e.counter } else if f == math.equation { counter(math.equation) } else { none }
  if c == none { return none }
  numbering(e.numbering, ..c.at(e.location()))
}
#let __tc_labels = (${list}${labels.length === 1 ? "," : ""})
#context [#metadata((
  pages: here().page(),
  headings: query(heading).map(h => (level: h.level, body: h.body, page: h.location().page(), num: __tc_num(h), label: if h.has("label") { str(h.label) } else { none })),
  labels: __tc_labels.map(l => {
    let r = query(label(l))
    if r.len() == 0 { none } else {
      let e = r.first()
      let f = e.func()
      (
        label: l, count: r.len(), func: repr(f), page: e.location().page(), num: __tc_num(e),
        kind: if f == figure { if type(e.kind) == str { e.kind } else { repr(e.kind) } } else { none },
        caption: if f == figure and e.caption != none { e.caption.body } else { none },
        body: if f == heading { e.body } else { none },
      )
    }
  }).filter(x => x != none),
  refs: query(ref).map(r => (target: str(r.target), page: r.location().page())),
)) <${PROBE_LABEL}>]
`;
}

/** Plain text of serialized Typst content (as emitted by `typst query`). */
export function plain(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v;
  if (typeof v !== "object") return String(v);
  if (Array.isArray(v)) return v.map(plain).join("");
  const o = v as Record<string, unknown>;
  switch (o.func) {
    case "space": case "linebreak": case "parbreak": return " ";
    case "smartquote": return o.double === false ? "'" : "\"";
  }
  if (typeof o.text === "string") return o.text;
  if (Array.isArray(o.children)) return plain(o.children);
  if (o.body !== undefined) return plain(o.body);
  if (o.child !== undefined) return plain(o.child);
  return "";
}
const clean = (s: string) => s.replace(/\s+/g, " ").trim();

interface RawProbe {
  pages: number;
  headings: { level: number; body: unknown; page: number; num: unknown; label: string | null }[];
  labels: { label: string; count: number; func: string; page: number; num: unknown; kind: string | null; caption: unknown; body: unknown }[];
  refs: { target: string; page: number }[];
}

export function assembleIndex(raw: RawProbe, scan: SourceScan): DocumentIndex {
  const used = new Set<number>();
  const headings = raw.headings.map((h) => {
    const text = clean(plain(h.body));
    const key = norm(text);
    let idx = scan.headings.findIndex((s, i) => !used.has(i) && s.level === h.level && s.key === key);
    if (idx < 0 && h.label) idx = scan.headings.findIndex((s, i) => !used.has(i) && s.label === h.label);
    if (idx < 0) idx = scan.headings.findIndex((s, i) => !used.has(i) && s.key === key && key !== "");
    const src = idx >= 0 ? (used.add(idx), scan.headings[idx]) : undefined;
    const def = !src && h.label ? scan.defs.get(h.label) : undefined;
    const at = src ?? def;
    return { level: h.level, text, numbering: h.num == null ? null : clean(plain(h.num)), page: h.page, label: h.label, ...(at ? { file: at.file, line: at.line } : {}) };
  });
  const refsByTarget = new Map<string, { page: number }[]>();
  for (const r of raw.refs) push(refsByTarget, r.target, { page: r.page });
  const labels = raw.labels.map((l) => {
    const kind = l.func === "figure" ? `figure (${l.kind ?? "?"})` : l.func;
    const text = l.caption != null ? clean(plain(l.caption)) : l.body != null ? clean(plain(l.body)) : null;
    const def = scan.defs.get(l.label);
    return {
      label: l.label, kind, numbering: l.num == null ? null : clean(plain(l.num)), page: l.page, text: text || null, count: l.count,
      ...(def ? { file: def.file, line: def.line } : {}),
      refs: refsByTarget.get(l.label) ?? [],
    };
  }).sort((a, b) => a.page - b.page || a.label.localeCompare(b.label));
  return { pageCount: raw.pages, headings, labels, refSources: Object.fromEntries(scan.refs) };
}

/** Labels to ask the probe about: definitions plus referenced names (programmatic labels can only be found via references). */
export function probeLabels(scan: SourceScan): string[] {
  return [...new Set([...scan.defs.keys(), ...scan.refs.keys()])].filter((l) => l !== PROBE_LABEL).slice(0, MAX_LABELS);
}
