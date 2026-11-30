import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { useLsp, type OutlineItem } from "~/features/editor/lsp/store";
import { refreshOutline } from "~/features/editor/lsp/features";
import { fileKind } from "./kind";

/** Headings of a Markdown document from the syntax tree (ATX and setext), without the closing `#`s. Code blocks never count. */
export function markdownOutline(state: EditorState): OutlineItem[] {
  const out: OutlineItem[] = [];
  (ensureSyntaxTree(state, state.doc.length, 50) ?? syntaxTree(state)).iterate({
    enter(n) {
      const m = /^(?:ATX|Setext)Heading([1-6])$/.exec(n.name);
      if (!m) return undefined;
      const line = state.doc.lineAt(n.from);
      const raw = n.name.startsWith("ATX") ? state.sliceDoc(n.from, n.to).replace(/^#{1,6}[ \t]*/, "").replace(/[ \t]+#+[ \t]*$/, "") : state.sliceDoc(n.from, state.doc.lineAt(n.from).to);
      const name = raw.replace(/\s+/g, " ").trim();
      if (name) out.push({ name, kind: "heading", line: line.number, column: 1, depth: Number(m[1]) - 1 });
      return false;
    },
  });
  return out;
}

/** Fill the shared outline (breadcrumbs, pinned headings, symbol picker, sidebar) for whatever kind of file is open. */
export function refreshOutlineFor(view: EditorView, path: string): void | Promise<void> {
  const kind = fileKind(path);
  if (kind === "typst") return refreshOutline(view);
  useLsp.getState().set({ outline: kind === "markdown" ? markdownOutline(view.state) : [], outlineSource: kind === "markdown" ? "syntax" : null });
}
