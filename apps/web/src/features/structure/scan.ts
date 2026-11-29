import { lexRegions, maskRegions } from "./lex";
import { cleanTitle } from "./sections";

/** Project-wide scanners for the structure navigator. Pure functions over file text. */

export interface Loc { path: string; offset: number; line: number; column: number }

export interface LabelDef extends Loc { name: string; /** Line text, trimmed, for context. */ context: string }
export interface LabelUse extends Loc { name: string; kind: "ref" | "call"; context: string }

export interface FigureInfo extends Loc {
  kind: "image" | "table" | "raw" | "other";
  caption: string;
  label: string | null;
  /** True for a bare `#table(` that is not inside a figure. */
  bare: boolean;
}

export interface TodoInfo extends Loc { tag: "TODO" | "FIXME" | "XXX" | "HACK"; text: string }

const NAME = "[A-Za-z_][\\w:.-]*";

function lineIndex(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
}

function locator(path: string, text: string) {
  const starts = lineIndex(text);
  return (offset: number): Loc => {
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid]! <= offset) lo = mid; else hi = mid - 1; }
    return { path, offset, line: lo + 1, column: offset - starts[lo]! + 1 };
  };
}

const lineText = (text: string, offset: number) => {
  const a = text.lastIndexOf("\n", offset - 1) + 1;
  let b = text.indexOf("\n", offset);
  if (b < 0) b = text.length;
  return text.slice(a, b).trim();
};

/* ------------------------------------------------------------------ labels */

/** Label definitions and references in one file. `<name>` right after `(`, `,` or `:` is an argument, not a definition. */
export function scanLabels(path: string, text: string): { defs: LabelDef[]; uses: LabelUse[] } {
  const regions = lexRegions(text);
  const masked = maskRegions(text, regions, ["line-comment", "block-comment", "raw"]);
  const at = locator(path, text);
  const defs: LabelDef[] = [], uses: LabelUse[] = [];
  for (const m of masked.matchAll(new RegExp(`<(${NAME})>`, "g"))) {
    const name = m[1]!.replace(/[.:]+$/, "");
    if (name !== m[1]) continue;
    const before = masked.slice(Math.max(0, m.index - 40), m.index);
    const call = /(\w[\w.-]*)\(\s*$|[,:]\s*$/.exec(before);
    if (call) uses.push({ ...at(m.index), name, kind: "call", context: lineText(text, m.index) });
    else defs.push({ ...at(m.index), name, context: lineText(text, m.index) });
  }
  // `label("name")` defines too (in code)
  for (const m of masked.matchAll(new RegExp(`\\blabel\\(\\s*"(${NAME})"\\s*\\)`, "g"))) defs.push({ ...at(m.index), name: m[1]!, context: lineText(text, m.index) });
  for (const m of masked.matchAll(new RegExp(`(^|[^\\w@.\\\\/])@(${NAME})`, "g"))) {
    const name = m[2]!.replace(/[.:]+$/, "");
    if (!name) continue;
    const offset = m.index + m[1]!.length;
    uses.push({ ...at(offset), name, kind: "ref", context: lineText(text, offset) });
  }
  return { defs, uses };
}

export interface LabelSummary { name: string; defs: LabelDef[]; uses: LabelUse[] }

/** Labels defined anywhere in the project, with every use; sorted by file order of the first definition. */
export function summarizeLabels(files: { path: string; text: string }[]): LabelSummary[] {
  const byName = new Map<string, LabelSummary>();
  const allUses: LabelUse[] = [];
  for (const f of files) {
    const { defs, uses } = scanLabels(f.path, f.text);
    for (const d of defs) {
      let s = byName.get(d.name);
      if (!s) { s = { name: d.name, defs: [], uses: [] }; byName.set(d.name, s); }
      s.defs.push(d);
    }
    allUses.push(...uses);
  }
  for (const u of allUses) byName.get(u.name)?.uses.push(u);
  return [...byName.values()];
}

/* ----------------------------------------------------------------- figures */

/** Index just after the bracket that closes the one at `open` (ignoring strings, raw and comments), or -1. */
function matchClose(masked: string, open: number): number {
  const pairs: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
  const stack: string[] = [];
  for (let i = open; i < masked.length; i++) {
    const c = masked[i]!;
    if (c in pairs) stack.push(pairs[c]!);
    else if (c === ")" || c === "]" || c === "}") {
      if (stack.pop() !== c) return -1;
      if (!stack.length) return i + 1;
    }
  }
  return -1;
}

function argValue(masked: string, text: string, start: number): string | null {
  const c = masked[start];
  if (c === "[" || c === "(" ) {
    const end = matchClose(masked, start);
    return end < 0 ? null : text.slice(start + 1, end - 1);
  }
  return null;
}

export function scanFigures(path: string, text: string): FigureInfo[] {
  const regions = lexRegions(text);
  const masked = maskRegions(text, regions);
  const at = locator(path, text);
  const out: FigureInfo[] = [];
  const figureRanges: [number, number][] = [];
  for (const m of masked.matchAll(/(?<![\w.])(#?)figure\s*\(/g)) {
    const start = m.index;
    const open = m.index + m[0].length - 1;
    const end = matchClose(masked, open);
    if (end < 0) continue;
    // must be in code: `#figure(` in markup, or `figure(` inside code
    if (!m[1] && !/(?:[=({\[,:]|return)\s*$/.test(masked.slice(Math.max(0, start - 40), start))) continue;
    figureRanges.push([start, end]);
    const body = masked.slice(open + 1, end - 1);
    const rawBody = text.slice(open + 1, end - 1);
    let kind: FigureInfo["kind"] = "other";
    const kindArg = /\bkind\s*:\s*(\w+)/.exec(body)?.[1];
    if (kindArg === "table" || kindArg === "image" || kindArg === "raw") kind = kindArg;
    else if (/\bimage\s*\(/.test(body)) kind = "image";
    else if (/\btable\s*\(/.test(body)) kind = "table";
    else if (/```|\braw\s*\(/.test(rawBody)) kind = "raw";
    let caption = "";
    const cap = /\bcaption\s*:\s*/.exec(body);
    if (cap) {
      let vStart = open + 1 + cap.index + cap[0].trimEnd().length;
      while (/\s/.test(text[vStart] ?? "")) vStart++;
      const direct = argValue(masked, text, vStart);
      if (direct != null) caption = direct;
      else {
        const fc = /^figure\.caption\s*\(/.exec(masked.slice(vStart));
        if (fc) {
          const close = matchClose(masked, vStart + fc[0].length - 1);
          const inner = close < 0 ? "" : masked.slice(vStart + fc[0].length - 1, close);
          const br = inner.lastIndexOf("[");
          if (close >= 0 && masked[close] === "[") caption = argValue(masked, text, close) ?? "";
          else if (br >= 0) caption = argValue(masked, text, vStart + fc[0].length - 1 + br) ?? "";
        } else {
          const q = /^"((?:[^"\\]|\\.)*)"/.exec(text.slice(vStart));
          if (q) caption = q[1]!;
        }
      }
    }
    const lbl = new RegExp(`^\\s*<(${NAME})>`).exec(masked.slice(end, end + 200));
    out.push({ ...at(start), kind, caption: cleanTitle(caption.replace(/\n/g, " ")), label: lbl?.[1] ?? null, bare: false });
  }
  for (const m of masked.matchAll(/(?<![\w.])#table\s*\(/g)) {
    const start = m.index;
    if (figureRanges.some(([a, b]) => start > a && start < b)) continue;
    const end = matchClose(masked, m.index + m[0].length - 1);
    const lbl = end > 0 ? new RegExp(`^\\s*<(${NAME})>`).exec(masked.slice(end, end + 200)) : null;
    out.push({ ...at(start), kind: "table", caption: "", label: lbl?.[1] ?? null, bare: true });
  }
  return out.sort((a, b) => a.offset - b.offset);
}

/* ------------------------------------------------------------------- todos */

export function scanTodos(path: string, text: string): TodoInfo[] {
  const at = locator(path, text);
  const out: TodoInfo[] = [];
  for (const r of lexRegions(text)) {
    if (r.kind !== "line-comment" && r.kind !== "block-comment") continue;
    const body = text.slice(r.from, r.to);
    for (const m of body.matchAll(/\b(TODO|FIXME|XXX|HACK)\b(?:\([^)]*\))?[:\s-]*([^\n]*)/g)) {
      const t = m[2]!.replace(/\*\/\s*$/, "").trim();
      out.push({ ...at(r.from + m.index), tag: m[1] as TodoInfo["tag"], text: t });
    }
  }
  return out;
}
