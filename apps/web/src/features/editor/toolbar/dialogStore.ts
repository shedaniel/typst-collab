import { create } from "zustand";
import type { EditorView } from "@codemirror/view";
import { editorBridge } from "../bridge";
import { findCite, findEquation, findFigure, findFootnote, findImage, findLabel, findLink, type Found } from "./constructs";
import { findTableModel, unparsedTableEnd } from "~/features/tables/findTable";

export type DialogKind = "link" | "image" | "figure" | "table" | "equation" | "cite" | "footnote" | "label";

interface ToolDialogState {
  kind: DialogKind | null;
  /** Existing construct being edited (pre-filled); null when inserting. */
  found: Found<unknown> | null;
  /** Selection text at open time, used to pre-fill new constructs. */
  selection: string;
  /** Set when the construct under the caret could not be parsed safely: we insert instead and say so. */
  fallback: boolean;
  open(kind: DialogKind): void;
  close(): void;
}

const finders: Record<DialogKind, (v: EditorView) => Found<unknown> | null> = {
  link: findLink, image: findImage, figure: findFigure, table: findTableModel, equation: findEquation, cite: findCite, footnote: findFootnote, label: findLabel,
};

const CALL_HINT: Partial<Record<DialogKind, RegExp>> = { table: /#?table\(/, image: /#?image\(/, figure: /#?figure\(/, link: /#?link\(/ };

export const useToolDialog = create<ToolDialogState>((set) => ({
  kind: null, found: null, selection: "", fallback: false,
  open(kind) {
    const view = editorBridge.view;
    if (!view) return;
    const found = finders[kind](view);
    const { from, to } = view.state.selection.main;
    // caret is inside a call of this kind that we cannot parse: say so rather than guess
    const around = view.state.sliceDoc(Math.max(0, from - 200), Math.min(view.state.doc.length, to + 200));
    // tables know precisely whether the caret sits in a table they could not read; others stay conservative
    const fallback = kind === "table" ? !found && unparsedTableEnd(view) != null : !found && !!CALL_HINT[kind]?.test(around) && false;
    set({ kind, found, selection: view.state.sliceDoc(from, to), fallback });
  },
  close: () => set({ kind: null, found: null }),
}));

/** Replace the construct being edited, or the selection when inserting. */
export function applySource(source: string, found: Found<unknown> | null) {
  const view = editorBridge.view;
  if (!view) return;
  const { from, to } = found ?? view.state.selection.main;
  view.dispatch({ changes: { from, to, insert: source }, selection: { anchor: from + source.length }, userEvent: "input.format", scrollIntoView: true });
  view.focus();
}
