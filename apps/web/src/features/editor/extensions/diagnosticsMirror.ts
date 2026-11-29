import { ViewPlugin, type EditorView } from "@codemirror/view";
import { lintGutter, setDiagnostics, type Diagnostic as CmDiagnostic } from "@codemirror/lint";
import type { Text } from "@codemirror/state";
import type { Diagnostic } from "@typst-collab/shared";
import { mergeDiagnostics, useProblems } from "~/features/problems/store";

function offsetOf(doc: Text, line: number, col: number): number {
  const l = doc.line(Math.max(1, Math.min(doc.lines, line)));
  return Math.min(l.to, l.from + Math.max(0, col - 1));
}

export function toCm(view: EditorView, d: Diagnostic): CmDiagnostic {
  const doc = view.state.doc;
  const from = offsetOf(doc, d.line, d.column);
  let to = d.endLine ? offsetOf(doc, d.endLine, d.endColumn ?? 1) : from;
  if (to <= from) {
    const w = view.state.wordAt(from);
    to = w && w.to > from ? w.to : Math.min(doc.length, from + 1);
  }
  return { from, to, severity: d.severity, message: d.hints?.length ? `${d.message}\n${d.hints.map((h) => `hint: ${h}`).join("\n")}` : d.message, source: "typst" };
}

/** Mirrors the shared problems store (compiler + language server) into this editor as squiggles + gutter marks. */
export const diagnosticsMirror = (path: string) => [
  lintGutter({ hoverTime: 250 }),
  ViewPlugin.fromClass(class {
    unsub: () => void;
    alive = true;
    constructor(readonly view: EditorView) {
      this.unsub = useProblems.subscribe(() => this.push());
      queueMicrotask(() => this.push());
    }
    push() {
      queueMicrotask(() => {
        if (!this.alive) return;
        const { compile, lsp, existing } = useProblems.getState();
        const mine = mergeDiagnostics(compile, lsp, existing).filter((d) => d.file === path);
        this.view.dispatch(setDiagnostics(this.view.state, mine.map((d) => toCm(this.view, d))));
      });
    }
    destroy() { this.alive = false; this.unsub(); }
  }),
];
