/**
 * Pure helpers for turning a language-server completion item into one precise document edit.
 * The server's `textEdit` range is the contract (the library's own source applies the first item's range to every
 * item); on top of it a safety net removes a sigil the item re-types when it is already in the document.
 */

export interface LspPosition { line: number; character: number }
export interface LspRange { start: LspPosition; end: LspPosition }
export interface LspTextEdit { range: LspRange; newText: string }
export interface LspInsertReplaceEdit { insert: LspRange; replace: LspRange; newText: string }

export interface LspCompletionItem {
  label: string;
  kind?: number;
  filterText?: string;
  insertText?: string;
  insertTextFormat?: 1 | 2;
  textEdit?: LspTextEdit | LspInsertReplaceEdit;
  textEditText?: string;
  additionalTextEdits?: LspTextEdit[];
  detail?: string;
  sortText?: string;
  documentation?: unknown;
}

export interface LspCompletionDefaults { editRange?: LspRange | { insert: LspRange; replace: LspRange }; insertTextFormat?: 1 | 2 }

/** Characters that open a construct in Typst; an item must never type its own opener on top of one that is already there. */
const SIGILS = new Set(["#", "$", "@", "<", '"']);

/** `before` is the character right before the replaced range. */
export function dropDuplicateSigil(before: string, text: string): string {
  return text.length > 1 && SIGILS.has(before) && text[0] === before ? text.slice(1) : text;
}

/**
 * LSP snippet syntax to CodeMirror's. Numbered fields keep their numbers (so repeated `$1` mirror), `$0` is CodeMirror's final field `${0}`, `${1|a,b|}` offers its first choice, and `\$`, `\}` and `\\` lose their escape (CodeMirror has none).
 */
export function lspToSnippet(text: string): string {
  return text.replace(/\\([$}\\])|\$\{(\d+)\|([^|}]*?)(?:,[^|}]*)*\|\}|\$\{(\d+)(?::([^}]*))?\}|\$(\d+)/g, (_m, esc, cn, choice, n, ph, bare) => {
    if (esc) return esc;
    const num = cn ?? n ?? bare;
    if (choice !== undefined) return `\${${num}:${choice}}`;
    if (ph) return `\${${num}:${ph}}`;
    return `\${${num}}`;
  });
}

export interface ItemEdit {
  from: number;
  to: number;
  text: string;
  snippet: boolean;
  extra: { from: number; to: number; text: string }[];
}

export interface EditContext {
  /** Cursor position when the completion was requested. */
  pos: number;
  /** LSP position to document offset; null when out of range. */
  offsetAt(p: LspPosition): number | null;
  sliceDoc(from: number, to: number): string;
  /** Start of the identifier before the cursor (used when the server gives no range). */
  wordStart: number;
}

const isRange = (e: LspRange | { insert: LspRange; replace: LspRange }): e is LspRange => "start" in e;

export function itemEdit(item: LspCompletionItem, defaults: LspCompletionDefaults | undefined, cx: EditContext): ItemEdit {
  const te = item.textEdit;
  const dr = defaults?.editRange;
  const range: LspRange | null = te ? ("range" in te ? te.range : te.insert) : dr ? (isRange(dr) ? dr : dr.insert) : null;
  let from = cx.wordStart, to = cx.pos;
  if (range) {
    const f = cx.offsetAt(range.start), t = cx.offsetAt(range.end);
    if (f != null && t != null && f <= t) { from = f; to = t; }
  }
  const raw = te?.newText ?? item.textEditText ?? item.insertText ?? item.label;
  const text = dropDuplicateSigil(from > 0 ? cx.sliceDoc(from - 1, from) : "", raw);
  const extra: ItemEdit["extra"] = [];
  for (const e of item.additionalTextEdits ?? []) {
    const f = cx.offsetAt(e.range.start), t = cx.offsetAt(e.range.end);
    if (f != null && t != null) extra.push({ from: f, to: t, text: e.newText });
  }
  return { from, to, text, snippet: (item.insertTextFormat ?? defaults?.insertTextFormat) === 2, extra };
}
