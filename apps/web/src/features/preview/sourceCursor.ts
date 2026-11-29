import { create } from "zustand";
import type { EditorView } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import { editorBridge } from "~/features/editor/bridge";

/**
 * The editor's own caret, as something the preview can look for: its exact position (for Typst's own mapping) and,
 * for the text-matching fallback, the prose on the caret's line.
 */
interface SourceCursor {
  seq: number;
  path: string | null;
  /** 0-based line and UTF-16 character */
  line: number;
  character: number;
  /** column of the first letter of the line's prose (a second, still exact, probe when the caret sits on a label or space) */
  proseCharacter: number;
  query: string;
  /** false when the caret is in code with no rendered location: the preview must stay where it is */
  active: boolean;
  /** the caret is inside `#footnote[…]`: the footnote area is a valid target */
  inFootnote: boolean;
}
export const useSourceCursor = create<SourceCursor>(() => ({ seq: 0, path: null, line: 0, character: 0, proseCharacter: 0, query: "", active: false, inFootnote: false }));

/** Syntax nodes whose content is rendered text. */
const TEXT_NODES = new Set(["Text", "Escape", "Shorthand", "SmartQuote", "Strong", "Emph", "Heading", "HeadingMarker", "ListMarker", "EnumMarker", "TermMarker", "Equation", "Math", "MathText", "MathIdent", "Raw", "RawTrimmed", "Dollar"]);
/** Code constructs: a caret inside one of these (before reaching rendered text) has no place in the output. */
const CODE_NODES = new Set(["LineComment", "BlockComment", "Str", "SetRule", "ShowRule", "LetBinding", "ModuleImport", "ModuleInclude", "Params", "Closure", "CodeBlock", "Args", "Hash", "Label", "Ref", "Link"]);

/**
 * Is the caret in renderable text (prose, headings, list items, content blocks, captions, table cells, math)? Walks up
 * from the leaf: the first of text-or-code wins, so `#figure(caption: [te|xt])` counts as text but `#set text(si|ze: 1pt)`
 * and comments do not. Whitespace counts only when prose sits right beside it on the same line.
 */
export function caretInText(state: EditorState, pos: number): boolean {
  const tree = syntaxTree(state);
  for (const side of [-1, 1] as const) {
    const leaf = tree.resolveInner(pos, side);
    if (leaf.name === "Space" || leaf.name === "Parbreak" || leaf.name === "Linebreak" || leaf.name === "Markup" || leaf.name === "Typst") {
      const line = state.doc.lineAt(pos);
      const before = line.text.slice(0, pos - line.from).trimEnd(), after = line.text.slice(pos - line.from).trimStart();
      const proseNear = (s: string, end: boolean) => { const w = end ? s.slice(-1) : s.slice(0, 1); return !!w && /[\p{L}\p{N}.,;:!?)\]]/u.test(w) && !s.startsWith("#") && !s.startsWith("//"); };
      if (proseNear(before, true) && !/^\s*(#|\/\/)/.test(line.text)) return true;
      if (proseNear(after, false)) return true;
      continue;
    }
    for (let n: typeof leaf | null = leaf; n; n = n.parent) {
      if (CODE_NODES.has(n.name)) break;
      if (TEXT_NODES.has(n.name)) return true;
    }
  }
  return false;
}

/** Is the caret inside the content of a `#footnote[…]` call? */
export function caretInFootnote(state: EditorState, pos: number): boolean {
  for (let n: ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]> | null = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent) {
    if (n.name !== "FuncCall") continue;
    const callee = n.firstChild;
    if (callee && /(^|\.)footnote$/.test(state.doc.sliceString(callee.from, callee.to))) return true;
  }
  return false;
}

/** The prose of the caret's own line, stripped of markup, calls, labels and refs (no guessing from other lines). */
export function queryAt(lineText: string): string {
  return lineText
    .replace(/^[\s=+\-*/]+/, "").replace(/#[A-Za-z][\w.]*(\([^)]*\))?/g, " ").replace(/<[^>]*>|@[\w:.-]+|`[^`]*`|\$[^$]*\$|https?:\/\/\S+/g, " ")
    .replace(/[*_#[\]]/g, " ").replace(/\s+/g, " ").trim();
}

let timer = 0;
/** Called on the local user's cursor moves and edits (never for remote changes). Throttled to ~100 ms. */
export function emitSourceCursor(view: EditorView) {
  window.clearTimeout(timer);
  timer = window.setTimeout(() => {
    if (!view.dom.isConnected) return;
    const head = view.state.selection.main.head;
    const active = caretInText(view.state, head);
    // in code: leave the preview exactly where the last text position put it
    if (!active) { useSourceCursor.setState((s) => ({ ...s, seq: s.seq + 1, active: false })); return; }
    const line = view.state.doc.lineAt(head);
    useSourceCursor.setState((s) => ({
      seq: s.seq + 1, path: editorBridge.path, line: line.number - 1, character: head - line.from, proseCharacter: Math.max(0, line.text.search(/[\p{L}\p{N}]/u)),
      query: queryAt(line.text), active: true, inFootnote: caretInFootnote(view.state, head),
    }));
  }, 100);
}
