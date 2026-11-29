import { create } from "zustand";
import type { EditorView } from "@codemirror/view";

/** The editor's own caret, as something the preview can look for: a prose snippet plus a rough position ratio. */
interface SourceCursor { seq: number; query: string; ratio: number }
export const useSourceCursor = create<SourceCursor>(() => ({ seq: 0, query: "", ratio: 0 }));

const SKIP = /^\s*(#(set|show|let|import|include)\b|\/\/|\$|```)/;

/** Nearest prose at or above the caret, stripped of markup, calls, labels and refs. */
export function queryAt(view: EditorView): string {
  const doc = view.state.doc;
  const start = doc.lineAt(view.state.selection.main.head).number;
  for (let n = start; n >= Math.max(1, start - 40); n--) {
    const text = doc.line(n).text;
    if (SKIP.test(text)) continue;
    const clean = text
      .replace(/^[\s=+\-*]+/, "").replace(/#[A-Za-z][\w.]*(\([^)]*\))?/g, " ").replace(/<[^>]*>|@[\w:.-]+|`[^`]*`|\$[^$]*\$|https?:\/\/\S+/g, " ")
      .replace(/[*_#[\]]/g, " ").replace(/\s+/g, " ").trim();
    if (clean.replace(/[^\p{L}]/gu, "").length >= 4) return clean;
  }
  return "";
}

let timer = 0;
/** Called on the local user's cursor moves and edits (never for remote changes). Throttled to ~100 ms. */
export function emitSourceCursor(view: EditorView) {
  window.clearTimeout(timer);
  timer = window.setTimeout(() => {
    if (!view.dom.isConnected) return;
    const line = view.state.doc.lineAt(view.state.selection.main.head).number;
    useSourceCursor.setState((s) => ({ seq: s.seq + 1, query: queryAt(view), ratio: (line - 1) / Math.max(1, view.state.doc.lines - 1) }));
  }, 100);
}
