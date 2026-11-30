import { ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import { useEditorStatus, NO_FORMAT, type FormatState } from "../status";

/** Formatting in effect at the caret, read from the syntax tree (drives the toolbar's pressed states). */
export function formatAt(state: EditorState, pos: number): FormatState {
  const f: FormatState = { ...NO_FORMAT };
  const line = state.doc.lineAt(pos).text.trimStart();
  if (/^-\s/.test(line)) f.bullet = true;
  if (/^(\+|\d+\.)\s/.test(line)) f.numbered = true;
  for (let n: { name: string; from: number; to: number; parent: unknown } | null = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent as typeof n) {
    switch (n.name) {
      case "Strong": f.bold = true; break;
      case "Emph": f.italic = true; break;
      case "Raw": f.raw = true; break;
      case "Link": f.link = true; f.construct ??= "link"; break;
      case "Label": f.construct ??= "label"; break;
      case "Ref": f.construct ??= "cite"; break;
      case "Equation": f.construct ??= "equation"; f.mode = "math"; break;
      case "Math": f.mode = "math"; break;
      case "Heading": f.heading = Math.max(f.heading, /^=+/.exec(state.sliceDoc(n.from, n.to))?.[0].length ?? 1); break;
      case "FuncCall": {
        const head = /^(underline|strike|quote|link|image|figure|table|footnote|cite)\b/.exec(state.sliceDoc(n.from, Math.min(n.to, n.from + 16)));
        if (head && ["image", "figure", "table", "footnote", "cite", "link"].includes(head[1]!)) f.construct ??= head[1] as FormatState["construct"];
        if (head?.[1] === "underline") f.underline = true; else if (head?.[1] === "strike") f.strike = true; else if (head?.[1] === "quote") f.quote = true; else if (head?.[1] === "link") f.link = true;
        break;
      }
      case "CodeBlock": if (f.mode !== "math") f.mode = "code"; break;
      case "ContentBlock": f.mode = f.mode === "math" ? "math" : "markup"; break;
      default: break;
    }
  }
  return f;
}

import { countRun } from "~/features/wordcount/count";
import { markdownFormatAt } from "~/features/notes/commands";
import type { FileKind } from "~/features/notes/kind";

/** Caret position, selection and word count for every file; `formatAt` (toolbar state) understands Typst, Markdown or nothing (other kinds). */
export const statusPluginFor = (kind: FileKind) => makeStatusPlugin(kind === "typst" ? formatAt : kind === "markdown" ? markdownFormatAt : () => NO_FORMAT);
const makeStatusPlugin = (format: (state: EditorState, pos: number) => FormatState) => ViewPlugin.fromClass(class {
  raf = 0;
  timer = 0;
  constructor(readonly view: EditorView) { this.report(); }
  update(u: ViewUpdate) {
    if (u.selectionSet || u.docChanged) {
      cancelAnimationFrame(this.raf);
      this.raf = requestAnimationFrame(() => this.report());
    }
  }
  report() {
    const { state } = this.view;
    const sel = state.selection.main;
    const line = state.doc.lineAt(sel.head);
    const selected = Math.abs(sel.to - sel.from);
    useEditorStatus.getState().set({ format: format(state, sel.head), line: line.number, column: sel.head - line.from + 1, selected, selectedWords: selected && selected < 200_000 ? countRun(state.sliceDoc(sel.from, sel.to), true).words : 0 });
  }
  destroy() { cancelAnimationFrame(this.raf); window.clearTimeout(this.timer); }
});
