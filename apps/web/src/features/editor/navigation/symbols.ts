import { findCitations, maskTypst, type CitationUse } from "~/features/bibliography/usage";

/**
 * Labels and citation keys as navigation targets. Pure: works on plain strings, so it is shared by the editor
 * (hover underline, Cmd-click, F12) and tested without a browser. This is the fallback behind the language server.
 */

export interface Loc {
  path: string;
  /** 1-based */
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
  /** Lines worth showing in a peek (a whole bib entry), 1-based inclusive. */
  block?: { from: number; to: number };
}

/** `@name` (reference or citation), or `<name>` (label definition, or the argument of ref()/cite()). */
export interface Sym { kind: "ref" | "label"; name: string; /** whole syntax incl. @ or <> */ from: number; to: number; /** true for `<name>` that names a label rather than using one */ definition: boolean }

const WORD = "[\\p{L}\\p{N}_]";
const CHARS = "[\\p{L}\\p{N}_:.\\-]";
const REF_RE = new RegExp(`(?<![\\p{L}\\p{N}_\\\\@])@(${WORD}${CHARS}*)`, "gu");
const LABEL_RE = new RegExp(`<(${WORD}${CHARS}*)>`, "gu");

const trimKey = (k: string) => k.replace(/[.:]+$/, "");

/** `<x>` right after `(`, `,` or `:` is an argument (`ref(<x>)`, `cite(<x>, form: …)`), not a definition. */
const isArgument = (before: string) => /[(,:]\s*$/.test(before);

/** Cuts a line at a `//` comment (not the `//` of a URL). */
function codePart(line: string): string {
  for (let i = line.indexOf("//"); i >= 0; i = line.indexOf("//", i + 2)) if (i === 0 || line[i - 1] !== ":") return line.slice(0, i);
  return line;
}

/** The reference or label at `col` (0-based) of one line of text. */
export function symbolInLine(line: string, col: number): Sym | null {
  const code = codePart(line);
  for (const m of code.matchAll(REF_RE)) {
    const name = trimKey(m[1]!);
    const from = m.index!, to = from + 1 + name.length;
    if (col >= from && col <= to) return { kind: "ref", name, from, to, definition: false };
  }
  for (const m of code.matchAll(LABEL_RE)) {
    const name = trimKey(m[1]!);
    if (name.length !== m[1]!.length) continue;
    const from = m.index!, to = from + m[0].length;
    if (col >= from && col <= to) return { kind: "label", name, from, to, definition: !isArgument(code.slice(0, from)) };
  }
  return null;
}

/* ------------------------------------------------------------------ index */

export interface LabelDef { name: string; loc: Loc }

function lineStarts(src: string): number[] {
  const out = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === "\n") out.push(i + 1);
  return out;
}
function locate(starts: number[], pos: number): { line: number; column: number } {
  let lo = 0, hi = starts.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid]! <= pos) lo = mid; else hi = mid - 1; }
  return { line: lo + 1, column: pos - starts[lo]! + 1 };
}

/** Every `<name>` that defines a label in one source (comments and raw blocks ignored). */
export function labelDefinitions(path: string, src: string): LabelDef[] {
  const masked = maskTypst(src);
  const starts = lineStarts(src);
  const out: LabelDef[] = [];
  for (const m of masked.matchAll(LABEL_RE)) {
    const name = trimKey(m[1]!);
    if (name.length !== m[1]!.length) continue;
    const at = m.index!;
    if (isArgument(masked.slice(Math.max(0, at - 40), at).split("\n").pop()!)) continue;
    const { line, column } = locate(starts, at); // the `<`, like the language server
    out.push({ name, loc: { path, line, column, endLine: line, endColumn: column + name.length + 2 } });
  }
  return out;
}

export interface BibEntryRef { key: string; path: string; line: number; format: "bibtex" | "hayagriva" }

export interface ProjectSymbols {
  labels: Map<string, Loc[]>;
  /** `@key`, `ref(<key>)`, `cite(<key>)` uses of anything (labels and bibliography keys alike). */
  uses: Map<string, CitationUse[]>;
  bib: Map<string, BibEntryRef[]>;
}

export interface SourceFiles { texts: Map<string, string> }

export function buildSymbols(typ: Map<string, string>, bib: BibEntryRef[]): ProjectSymbols {
  const labels = new Map<string, Loc[]>(), uses = new Map<string, CitationUse[]>(), bibMap = new Map<string, BibEntryRef[]>();
  const sorted = [...typ.keys()].sort();
  for (const path of sorted) {
    const src = typ.get(path)!;
    for (const d of labelDefinitions(path, src)) (labels.get(d.name) ?? labels.set(d.name, []).get(d.name)!).push(d.loc);
    for (const u of findCitations(path, src)) (uses.get(u.key) ?? uses.set(u.key, []).get(u.key)!).push(u);
  }
  for (const b of bib) (bibMap.get(b.key) ?? bibMap.set(b.key, []).get(b.key)!).push(b);
  return { labels, uses, bib: bibMap };
}

/** Where a bibliography entry starts: the key on its first line. */
export function bibLoc(entry: BibEntryRef, fileText: string | undefined): Loc {
  const lines = fileText?.split("\n") ?? [];
  const text = lines[entry.line - 1] ?? "";
  let col = text.indexOf(entry.key);
  if (col < 0) col = 0;
  // the whole entry, for peeking: until a blank line or the next entry
  let to = entry.line;
  while (to < lines.length && to - entry.line < 40 && !(lines[to] ?? "").startsWith("@") && (lines[to] ?? "").trim() !== "") to++;
  return { path: entry.path, line: entry.line, column: col + 1, endLine: entry.line, endColumn: col + 1 + entry.key.length, block: { from: entry.line, to } };
}

/** Where a `@name` / `<name>` is defined: a label in any `.typ` file first, else a bibliography entry. */
export function definitionsOf(name: string, sym: ProjectSymbols, bibText: (path: string) => string | undefined): Loc[] {
  const labels = sym.labels.get(name);
  if (labels?.length) return labels;
  return (sym.bib.get(name) ?? []).map((b) => bibLoc(b, bibText(b.path)));
}

/** Every place that mentions `name`: its definition(s) plus all uses. Sorted by file and position. */
export function usagesOf(name: string, sym: ProjectSymbols, bibText: (path: string) => string | undefined): Loc[] {
  const out: Loc[] = [...definitionsOf(name, sym, bibText)];
  for (const u of sym.uses.get(name) ?? []) {
    const len = u.syntaxTo - u.syntaxFrom;
    out.push({ path: u.path, line: u.line, column: u.column, endLine: u.line, endColumn: u.column + len });
  }
  const seen = new Set<string>();
  return out.filter((l) => { const k = `${l.path}:${l.line}:${l.column}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line || a.column - b.column);
}
