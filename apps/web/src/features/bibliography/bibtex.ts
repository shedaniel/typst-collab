/**
 * BibTeX / BibLaTeX parsing, serialisation and minimal text edits. Pure (no DOM, no Yjs).
 *
 * Every entry and field keeps exact source offsets so edits touch only what changed and the rest of the file keeps
 * its formatting (indentation, delimiter style, alignment, field order, comments between entries).
 */

export interface Range { from: number; to: number }
export interface TextEdit { from: number; to: number; insert: string }

export type Delim = "brace" | "quote" | "bare";

export interface BibField {
  /** As written. */
  name: string;
  /** Lowercase name, for lookups. */
  key: string;
  /** Value source between the delimiters (braces of a single `{…}`/`"…"` part stripped); for concatenations the whole expression. */
  raw: string;
  /** Resolved value: concatenation joined, @string macros and month names expanded; inner braces kept. */
  value: string;
  delim: Delim;
  /** `name = value` (without the separating comma). */
  range: Range;
  /** The whole value expression including delimiters. */
  valueRange: Range;
}

export interface BibEntry {
  /** As written, e.g. `Article`. */
  type: string;
  key: string;
  fields: BibField[];
  /** From `@` to the closing delimiter, inclusive. */
  range: Range;
  typeRange: Range;
  keyRange: Range;
  /** Offset of the closing `}` / `)`. */
  closeAt: number;
}

export interface BibParseError { message: string; at: number }

export interface ParsedBib {
  entries: BibEntry[];
  strings: Map<string, string>;
  preambles: string[];
  errors: BibParseError[];
}

const MONTHS: Record<string, string> = { jan: "1", feb: "2", mar: "3", apr: "4", may: "5", jun: "6", jul: "7", aug: "8", sep: "9", oct: "10", nov: "11", dec: "12" };
const IDENT = /[^\s"#%'(),={}@]/;

class Scanner {
  i = 0;
  constructor(readonly s: string) {}
  get eof() { return this.i >= this.s.length; }
  peek() { return this.s[this.i] ?? ""; }
  ws() { while (this.i < this.s.length && /\s/.test(this.s[this.i]!)) this.i++; }
  ident(): string {
    const start = this.i;
    while (this.i < this.s.length && IDENT.test(this.s[this.i]!)) this.i++;
    return this.s.slice(start, this.i);
  }
  /** At `{`: returns the offset just after the matching `}` or -1. */
  balanced(open = "{", close = "}"): number {
    let depth = 0;
    for (let j = this.i; j < this.s.length; j++) {
      const c = this.s[j]!;
      if (c === "\\") { j++; continue; }
      if (c === open) depth++;
      else if (c === close && --depth === 0) return j + 1;
    }
    return -1;
  }
  /** At `"`: offset after the closing quote (quotes inside braces don't count) or -1. */
  quoted(): number {
    let depth = 0;
    for (let j = this.i + 1; j < this.s.length; j++) {
      const c = this.s[j]!;
      if (c === "\\") { j++; continue; }
      if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (c === '"' && depth <= 0) return j + 1;
    }
    return -1;
  }
}

class Fail extends Error { constructor(message: string, readonly at: number) { super(message); } }

interface Part { kind: Delim; text: string; macro?: string }

function parseValue(sc: Scanner, close: string): { parts: Part[]; range: Range } {
  const parts: Part[] = [];
  sc.ws();
  const from = sc.i;
  let to = from;
  for (;;) {
    sc.ws();
    const c = sc.peek();
    if (c === "{") {
      const end = sc.balanced();
      if (end < 0) throw new Fail("Unbalanced braces in a field value", sc.i);
      parts.push({ kind: "brace", text: sc.s.slice(sc.i + 1, end - 1) });
      sc.i = end;
    } else if (c === '"') {
      const end = sc.quoted();
      if (end < 0) throw new Fail("Unterminated quoted value", sc.i);
      parts.push({ kind: "quote", text: sc.s.slice(sc.i + 1, end - 1) });
      sc.i = end;
    } else {
      const id = sc.ident();
      if (!id) throw new Fail(c === close || c === "," ? "Missing field value" : `Unexpected “${c}” in a field value`, sc.i);
      parts.push({ kind: "bare", text: id, macro: /^\d+$/.test(id) ? undefined : id });
    }
    to = sc.i;
    sc.ws();
    if (sc.peek() === "#") { sc.i++; continue; }
    return { parts, range: { from, to } };
  }
}

function resolve(parts: Part[], strings: Map<string, string>): string {
  return parts.map((p) => (p.macro ? strings.get(p.macro.toLowerCase()) ?? MONTHS[p.macro.toLowerCase()] ?? p.macro : p.text)).join("");
}

/** Parse a .bib file. Never throws: malformed entries are skipped (recorded in `errors`) and parsing resumes at the next `@`. */
export function parseBibtex(src: string): ParsedBib {
  const out: ParsedBib = { entries: [], strings: new Map(), preambles: [], errors: [] };
  const sc = new Scanner(src);
  while (!sc.eof) {
    const at = src.indexOf("@", sc.i);
    if (at < 0) break;
    sc.i = at + 1;
    try {
      sc.ws();
      const typeFrom = sc.i;
      const type = sc.ident();
      const typeTo = sc.i;
      if (!type) { continue; } // stray "@" in a comment
      sc.ws();
      const open = sc.peek();
      if (open !== "{" && open !== "(") { continue; } // e.g. an e-mail address in free text
      const close = open === "{" ? "}" : ")";
      const lower = type.toLowerCase();
      if (lower === "comment") {
        const end = sc.balanced(open, close);
        sc.i = end < 0 ? src.length : end;
        continue;
      }
      if (lower === "preamble") {
        sc.i++;
        const v = parseValue(sc, close);
        out.preambles.push(resolve(v.parts, out.strings));
        sc.ws();
        if (sc.peek() !== close) throw new Fail("Expected the end of @preamble", sc.i);
        sc.i++;
        continue;
      }
      sc.i++;
      sc.ws();
      if (lower === "string") {
        const name = sc.ident();
        sc.ws();
        if (!name || sc.peek() !== "=") throw new Fail("Malformed @string", sc.i);
        sc.i++;
        const v = parseValue(sc, close);
        out.strings.set(name.toLowerCase(), resolve(v.parts, out.strings));
        sc.ws();
        if (sc.peek() !== close) throw new Fail("Expected the end of @string", sc.i);
        sc.i++;
        continue;
      }
      // regular entry: key, then fields
      const keyFrom = sc.i;
      while (!sc.eof && !/[\s,]/.test(sc.peek()) && sc.peek() !== close) sc.i++;
      const key = src.slice(keyFrom, sc.i);
      const keyRange = { from: keyFrom, to: sc.i };
      if (!key) throw new Fail(`@${type} has no cite key`, keyFrom);
      sc.ws();
      const fields: BibField[] = [];
      for (;;) {
        sc.ws();
        if (sc.peek() === ",") { sc.i++; continue; }
        if (sc.peek() === close) break;
        if (sc.eof) throw new Fail(`@${type}{${key}, …} is not closed`, at);
        if (sc.peek() === "@") throw new Fail(`@${type}{${key}, …} is not closed`, at);
        const nameFrom = sc.i;
        const name = sc.ident();
        if (!name) throw new Fail(`Unexpected “${sc.peek()}” in @${type}{${key}}`, sc.i);
        sc.ws();
        if (sc.peek() !== "=") throw new Fail(`Field “${name}” has no “=”`, sc.i);
        sc.i++;
        const v = parseValue(sc, close);
        const single = v.parts.length === 1 ? v.parts[0]! : null;
        fields.push({
          name, key: name.toLowerCase(),
          raw: single && single.kind !== "bare" ? single.text : src.slice(v.range.from, v.range.to),
          value: resolve(v.parts, out.strings),
          delim: single ? single.kind : "bare",
          range: { from: nameFrom, to: v.range.to },
          valueRange: v.range,
        });
        sc.ws();
        if (sc.peek() !== "," && sc.peek() !== close) throw new Fail(`Expected “,” after field “${name}”`, sc.i);
      }
      const closeAt = sc.i;
      sc.i++;
      out.entries.push({ type, key, fields, range: { from: at, to: sc.i }, typeRange: { from: typeFrom, to: typeTo }, keyRange, closeAt });
    } catch (e) {
      if (!(e instanceof Fail)) throw e;
      out.errors.push({ message: e.message, at: e.at });
      // resume at the next "@" that starts a line (or the next one at all)
      const nextLine = src.slice(Math.max(e.at, at + 1)).search(/\n\s*@/);
      sc.i = nextLine < 0 ? src.length : Math.max(e.at, at + 1) + nextLine + 1;
    }
  }
  return out;
}

export const field = (e: BibEntry, name: string) => e.fields.find((f) => f.key === name.toLowerCase());
export const fieldValue = (e: BibEntry, name: string) => field(e, name)?.value ?? "";

/* ------------------------------------------------------------------------------------------------ serialisation */

export interface EntryDraft { type: string; key: string; fields: { name: string; value: string }[] }

/** Choose delimiters for a new value: bare for plain numbers, braces otherwise (escaping unbalanced braces). */
export function formatValue(value: string, prefer: Delim = "brace"): string {
  if (prefer === "bare" && /^\d+$/.test(value)) return value;
  if (/^\d+$/.test(value) && prefer !== "quote") return `{${value}}`;
  const balancedValue = isBalanced(value) ? value : value.replace(/(?<!\\)([{}])/g, "\\$1");
  if (prefer === "quote" && !/(?<!\\)"/.test(stripBraced(balancedValue))) return `"${balancedValue}"`;
  return `{${balancedValue}}`;
}

function stripBraced(s: string) { let d = 0, out = ""; for (const c of s) { if (c === "{") d++; else if (c === "}") d--; else if (d === 0) out += c; } return out; }

export function isBalanced(s: string): boolean {
  let d = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "\\") { i++; continue; }
    if (c === "{") d++;
    else if (c === "}" && --d < 0) return false;
  }
  return d === 0;
}

export interface Style { indent: string; sep: string; align: number }
const DEFAULT_STYLE: Style = { indent: "  ", sep: " = ", align: 0 };

export function serializeEntry(d: EntryDraft, style: Partial<Style> = {}): string {
  const st = { ...DEFAULT_STYLE, ...style };
  const lines = d.fields.filter((f) => f.value.trim() !== "").map((f) => `${st.indent}${f.name.padEnd(st.align)}${st.sep}${formatValue(f.value)},`);
  return `@${d.type}{${d.key},\n${lines.join("\n")}${lines.length ? "\n" : ""}}`;
}

/** Infers indentation and `=` spacing from the first entry with fields, so new fields match the file. */
export function detectStyle(src: string, entries: BibEntry[]): Style {
  for (const e of entries) {
    const f = e.fields[0];
    if (!f) continue;
    const lineStart = src.lastIndexOf("\n", f.range.from - 1) + 1;
    const indent = src.slice(lineStart, f.range.from);
    if (!/^[ \t]*$/.test(indent)) continue;
    const between = src.slice(f.range.from + f.name.length, f.valueRange.from);
    const m = /^(\s*)=(\s*)$/.exec(between);
    if (!m) continue;
    // aligned files pad names to a common width
    const widths = e.fields.map((x) => src.slice(x.range.from, x.valueRange.from).indexOf("="));
    const aligned = e.fields.length > 1 && widths.every((w) => w === widths[0]) && e.fields.some((x) => x.name.length < widths[0]! - 1);
    return { indent: indent || "  ", sep: aligned ? ` = ` : `${m[1]}=${m[2]}`, align: aligned ? widths[0]! - 1 : 0 };
  }
  return DEFAULT_STYLE;
}

/* ----------------------------------------------------------------------------------------------- minimal edits */

/** Back-to-front order (for equal starts, replacements before pure insertions) so offsets stay valid while applying. */
export const sortForApply = (edits: TextEdit[]) => [...edits].sort((a, b) => b.from - a.from || b.to - a.to);

export function applyEdits(src: string, edits: TextEdit[]): string {
  let out = src;
  for (const e of sortForApply(edits)) out = out.slice(0, e.from) + e.insert + out.slice(e.to);
  return out;
}

export interface EntryUpdate {
  type?: string;
  key?: string;
  /** Field name → new value. `null` or "" removes the field. Fields not mentioned stay untouched. */
  fields?: Record<string, string | null>;
}

/** Edits that turn `entry` into the updated entry, touching only changed spans. Edits never overlap. */
export function updateEntryEdits(src: string, entry: BibEntry, upd: EntryUpdate, style = detectStyle(src, [entry])): TextEdit[] {
  const edits: TextEdit[] = [];
  if (upd.type && upd.type !== entry.type) edits.push({ ...entry.typeRange, insert: upd.type });
  if (upd.key && upd.key !== entry.key) edits.push({ ...entry.keyRange, insert: upd.key });
  const adds: { name: string; value: string }[] = [];
  const removed = new Set<BibField>();
  for (const [name, value] of Object.entries(upd.fields ?? {})) {
    const f = field(entry, name);
    if (!f) { if (value) adds.push({ name, value }); continue; }
    if (!value) { removed.add(f); continue; }
    if (value === f.raw) continue; // unchanged (also keeps @string macros and `#` concatenations intact)
    edits.push({ ...f.valueRange, insert: formatValue(value, f.delim) });
  }
  // removals: take the field plus the comma/whitespace that ties it to its neighbours
  for (const f of removed) edits.push(removalRange(src, entry, f, adds.length > 0));
  if (adds.length) edits.push(insertFieldsEdit(src, entry, adds, style, removed));
  return mergeAdjacent(edits);
}

function removalRange(src: string, entry: BibEntry, f: BibField, keepPrevComma: boolean): TextEdit {
  // from the end of the previous token (the key or previous field) up to the end of this field, keeping the following comma
  const idx = entry.fields.indexOf(f);
  const prevEnd = idx === 0 ? entry.keyRange.to : entry.fields[idx - 1]!.range.to;
  // keep the previous field's comma: start right after it
  let from = prevEnd;
  const afterPrev = src.slice(prevEnd, f.range.from);
  const comma = afterPrev.indexOf(",");
  if (comma >= 0) from = prevEnd + comma + 1;
  let to = f.range.to;
  const rest = src.slice(to, entry.closeAt);
  const m = /^\s*,/.exec(rest);
  if (m) to += m[0].length;
  else if (comma >= 0 && idx > 0 && !keepPrevComma) from = prevEnd; // last field without trailing comma: drop the previous comma instead
  return { from, to, insert: "" };
}

function insertFieldsEdit(src: string, entry: BibEntry, adds: { name: string; value: string }[], st: Style, removed: Set<BibField>): TextEdit {
  const remaining = entry.fields.filter((f) => !removed.has(f));
  const last = remaining[remaining.length - 1];
  const body = adds.map((a) => `${st.indent}${a.name.padEnd(st.align)}${st.sep}${formatValue(a.value)},`).join("\n");
  if (!last) {
    // only the key: put fields after "key," on their own lines
    const afterKey = src.slice(entry.keyRange.to, entry.closeAt);
    const hasComma = /^\s*,/.exec(afterKey);
    const at = hasComma ? entry.keyRange.to + hasComma[0].length : entry.keyRange.to;
    return { from: at, to: at, insert: `${hasComma ? "" : ","}\n${body}\n` };
  }
  const tail = src.slice(last.range.to, entry.closeAt);
  const m = /^\s*,/.exec(tail);
  if (m) {
    const at = last.range.to + m[0].length;
    return { from: at, to: at, insert: `\n${body}` };
  }
  return { from: last.range.to, to: last.range.to, insert: `,\n${body.replace(/,$/, "")}` };
}

function mergeAdjacent(edits: TextEdit[]): TextEdit[] {
  const sorted = [...edits].sort((a, b) => a.from - b.from || a.to - b.to);
  const out: TextEdit[] = [];
  for (const e of sorted) {
    const prev = out[out.length - 1];
    if (prev && e.from < prev.to) { prev.to = Math.max(prev.to, e.to); prev.insert += e.insert; } // overlapping removals
    else out.push({ ...e });
  }
  return out;
}

/** Remove an entry plus the blank line that separated it, leaving neighbours with a single blank line between them. */
export function deleteEntryEdit(src: string, entry: BibEntry): TextEdit {
  let from = entry.range.from, to = entry.range.to;
  // trailing whitespace up to and including the line break(s)
  const after = /^[ \t]*(\r?\n)?([ \t]*\r?\n)*/.exec(src.slice(to))![0];
  to += after.length;
  // leading indentation on the entry's own line
  const lineStart = src.lastIndexOf("\n", from - 1) + 1;
  if (/^[ \t]*$/.test(src.slice(lineStart, from))) from = lineStart;
  if (to >= src.length) {
    // last entry: also eat the blank lines before it
    const before = /(\r?\n[ \t]*)*$/.exec(src.slice(0, from))![0];
    from -= before.length;
    return { from, to, insert: from > 0 ? "\n" : "" };
  }
  return { from, to, insert: "" };
}

/** Append entry source at the end of the file with one blank line before it. */
export function appendEntryEdit(src: string, entryText: string): TextEdit {
  const nl = src.includes("\r\n") ? "\r\n" : "\n";
  const text = nl === "\n" ? entryText : entryText.replace(/\n/g, "\r\n");
  const trimmedEnd = src.replace(/\s+$/, "");
  const prefix = trimmedEnd.length ? nl + nl : "";
  return { from: trimmedEnd.length, to: src.length, insert: `${prefix}${text}${nl}` };
}

/* --------------------------------------------------------------------------------------------- display helpers */

const ACCENTS: Record<string, Record<string, string>> = {
  '"': { a: "ä", o: "ö", u: "ü", e: "ë", i: "ï", A: "Ä", O: "Ö", U: "Ü", E: "Ë", I: "Ï", y: "ÿ" },
  "'": { a: "á", e: "é", i: "í", o: "ó", u: "ú", y: "ý", c: "ć", n: "ń", s: "ś", z: "ź", A: "Á", E: "É", I: "Í", O: "Ó", U: "Ú", C: "Ć", S: "Ś", Z: "Ź" },
  "`": { a: "à", e: "è", i: "ì", o: "ò", u: "ù", A: "À", E: "È", I: "Ì", O: "Ò", U: "Ù" },
  "^": { a: "â", e: "ê", i: "î", o: "ô", u: "û", A: "Â", E: "Ê", I: "Î", O: "Ô", U: "Û" },
  "~": { a: "ã", n: "ñ", o: "õ", A: "Ã", N: "Ñ", O: "Õ" },
  c: { c: "ç", C: "Ç", s: "ş", S: "Ş" },
  v: { c: "č", s: "š", z: "ž", r: "ř", e: "ě", n: "ň", C: "Č", S: "Š", Z: "Ž", R: "Ř" },
  u: { a: "ă", g: "ğ", A: "Ă", G: "Ğ" },
  H: { o: "ő", u: "ű", O: "Ő", U: "Ű" },
  "=": { a: "ā", e: "ē", i: "ī", o: "ō", u: "ū" },
  ".": { z: "ż", Z: "Ż", e: "ė" },
  k: { a: "ą", e: "ę", A: "Ą", E: "Ę" },
};
const NAMED: Record<string, string> = { ss: "ß", ae: "æ", AE: "Æ", oe: "œ", OE: "Œ", o: "ø", O: "Ø", aa: "å", AA: "Å", l: "ł", L: "Ł", i: "ı", textendash: "–", textemdash: "—", dag: "†", S: "§", P: "¶", copyright: "©", textregistered: "®", LaTeX: "LaTeX", TeX: "TeX" };

/** LaTeX-ish field text → plain readable text (accents, escapes, dashes, braces). */
export function toPlain(v: string): string {
  let s = v;
  s = s.replace(/\\([`'"^~=.])\s*\{?\\?([A-Za-z])\}?/g, (m, a: string, c: string) => ACCENTS[a]?.[c] ?? m);
  s = s.replace(/\\([cvuHk])\s*\{\\?([A-Za-z])\}/g, (m, a: string, c: string) => ACCENTS[a]?.[c] ?? m);
  s = s.replace(/\\([cvuHk]) ([A-Za-z])/g, (m, a: string, c: string) => ACCENTS[a]?.[c] ?? m);
  s = s.replace(/\\([A-Za-z]+)\b\s?(\{\})?/g, (m, n: string) => NAMED[n] ?? (/(emph|textit|textbf|textsc|texttt|mathrm|mbox|url|textsuperscript|textsubscript)$/.test(n) ? "" : m));
  s = s.replace(/\\([&%$#_{}])/g, "$1").replace(/---/g, "—").replace(/--/g, "–").replace(/~/g, " ").replace(/[{}]/g, "").replace(/\\\\/g, " ");
  return s.replace(/\s+/g, " ").trim();
}

export interface Person { family: string; given: string }

/** Split a BibTeX name list (`and`-separated, `Last, First` or `First Last`, braces protect). */
export function parseNames(v: string): Person[] {
  const parts: string[] = [];
  let depth = 0, cur = "";
  const tokens = v.split(/(\s+and\s+|[{}])/i);
  for (const t of tokens) {
    if (t === "{") depth++;
    else if (t === "}") depth--;
    if (depth === 0 && /^\s+and\s+$/i.test(t)) { parts.push(cur); cur = ""; } else cur += t;
  }
  if (cur.trim()) parts.push(cur);
  return parts.map((p) => p.trim()).filter(Boolean).map((p) => {
    if (/^\{[^{}]*\}$/.test(p)) return { family: toPlain(p), given: "" }; // {Organisation Name}
    const comma = splitTop(p, ",");
    if (comma.length >= 2) return { family: toPlain(comma[0]!), given: toPlain(comma.slice(1).reverse().join(" ")) };
    const words = splitTop(p, " ").filter(Boolean);
    if (words.length === 1) return { family: toPlain(words[0]!), given: "" };
    // "von" particles stay with the family name
    let i = words.length - 1;
    while (i > 0 && /^[a-z]/.test(words[i - 1]!) && words.length - i < 3) i--;
    return { family: toPlain(words.slice(i).join(" ")), given: toPlain(words.slice(0, i).join(" ")) };
  });
}

function splitTop(s: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0, cur = "";
  for (const c of s) {
    if (c === "{") depth++;
    else if (c === "}") depth--;
    if (c === sep && depth === 0) { out.push(cur.trim()); cur = ""; } else cur += c;
  }
  out.push(cur.trim());
  return out;
}

export function formatAuthors(people: Person[], max = 3): string {
  if (!people.length) return "";
  const names = people.map((p) => p.family);
  if (names.length > max) return `${names[0]} et al.`;
  if (names.length === 1) return names[0]!;
  return `${names.slice(0, -1).join(", ")} & ${names[names.length - 1]}`;
}

/** The year of an entry: `year`, else the start of a BibLaTeX `date`. */
export function entryYear(e: BibEntry): string {
  return toPlain(fieldValue(e, "year")) || /\d{4}/.exec(fieldValue(e, "date"))?.[0] || "";
}

export const VALID_KEY = /^[^\s,{}()"#%'=\\~]+$/;
