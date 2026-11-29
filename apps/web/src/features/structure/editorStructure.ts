import { create } from "zustand";
import { Prec, type EditorState, type Extension } from "@codemirror/state";
import { EditorView, ViewPlugin, keymap, type Command, type ViewUpdate } from "@codemirror/view";
import { syntaxTree, syntaxTreeAvailable } from "@codemirror/language";
import { toast } from "~/lib/toasts";
import { flashRange } from "~/features/editor/extensions/flash";
import { outlineFromSyntax } from "~/features/editor/lsp/features";
import type { OutlineItem } from "~/features/editor/lsp/store";
import { moveSection, moveSectionBySibling, scanHeadings, sectionAt, type Heading, type MoveResult } from "./sections";

/** Live headings of the file in the editor + the section the caret is in, for the structure panel. */
interface StructureState {
  path: string | null;
  headings: Heading[];
  /** Index of the section containing the caret, -1 before the first heading. */
  current: number;
  /** `#let` bindings (functions and values), from the syntax tree. */
  defs: OutlineItem[];
  set(p: Partial<Omit<StructureState, "set">>): void;
}

export const useStructure = create<StructureState>((set) => ({ path: null, headings: [], current: -1, defs: [], set: (p) => set(p) }));

/** Headings of the document: the text scan, minus anything the parser says is not a heading (e.g. `=` inside code). */
export function headingsOf(state: EditorState): Heading[] {
  const hs = scanHeadings(state.doc.toString());
  if (!syntaxTreeAvailable(state, state.doc.length)) return hs;
  const tree = syntaxTree(state);
  return hs.filter((h) => {
    for (let n: { name: string; parent: unknown } | null = tree.resolveInner(h.marker + 1, -1); n; n = n.parent as typeof n) {
      if (n.name === "Heading") return true;
      if (n.name === "CodeBlock" || n.name === "Raw" || n.name === "Str") return false;
    }
    return true; // the parser did not mark it; trust the scan rather than hide a heading
  });
}

function publish(view: EditorView, path: string, recompute: boolean) {
  const s = useStructure.getState();
  const headings = recompute || s.path !== path ? headingsOf(view.state) : s.headings;
  const current = sectionAt(headings, view.state.selection.main.head);
  const defs = recompute || s.path !== path ? outlineFromSyntax(view).filter((o) => o.kind === "function" || o.kind === "variable") : s.defs;
  if (s.path !== path || headings !== s.headings || current !== s.current) s.set({ path, headings, current, defs });
}

/** Keeps `useStructure` in step with the editor (debounced on edits, immediate on caret moves). */
export const structureTracker = (path: string): Extension => ViewPlugin.fromClass(class {
  timer = 0;
  constructor(readonly view: EditorView) { queueMicrotask(() => publish(view, path, true)); }
  update(u: ViewUpdate) {
    if (u.docChanged) {
      window.clearTimeout(this.timer);
      this.timer = window.setTimeout(() => publish(this.view, path, true), 160);
    } else if (u.selectionSet || u.focusChanged) {
      if (u.view.hasFocus || u.selectionSet) publish(u.view, path, syntaxTreeAvailable(u.state) && useStructure.getState().headings.length === 0);
    }
  }
  destroy() { window.clearTimeout(this.timer); }
});

/** Dispatch a move as ONE transaction (one undo step), then flash the moved heading. */
export function applyMove(view: EditorView, r: MoveResult, opts: { caretOffset?: number } = {}): number {
  view.dispatch({ changes: r.changes, userEvent: "move.section", scrollIntoView: false });
  const doc = view.state.doc;
  const from = Math.min(r.newFrom, doc.length);
  const lineEnd = doc.lineAt(from).to;
  const anchor = Math.min(doc.length, from + (opts.caretOffset ?? 0));
  view.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(from, { y: "nearest", yMargin: 60 }) });
  flashRange(view, from, lineEnd);
  publish(view, useStructure.getState().path ?? "", true);
  return from;
}

/** Move heading `src` before heading `before` (or to the end) at `level`. Returns the new heading offset, or null. */
export function moveHeading(view: EditorView, src: number, before: number, level?: number): number | null {
  const r = moveSection(view.state.doc.toString(), headingsOf(view.state), src, before, level);
  return r ? applyMove(view, r) : null;
}

export function moveHeadingBySibling(view: EditorView, i: number, dir: -1 | 1, caretOffset = 0): number | null {
  const hs = headingsOf(view.state);
  if (!hs[i]) return null;
  const r = moveSectionBySibling(view.state.doc.toString(), hs, i, dir);
  if (!r) { toast.info(dir < 0 ? "Already the first section at this level" : "Already the last section at this level"); return null; }
  return applyMove(view, r, { caretOffset });
}

/** Promote (-1) / demote (+1) a section in place, with its sub-sections. */
export function shiftSection(view: EditorView, i: number, delta: -1 | 1): number | null {
  const hs = headingsOf(view.state);
  const h = hs[i];
  if (!h || h.level + delta < 1) return null;
  const r = moveSection(view.state.doc.toString(), hs, i, i, h.level + delta);
  return r ? applyMove(view, r) : null;
}

/** Alt-Shift-Up/Down: move the section under the caret. Falls through (copy line) outside any section. */
export const moveSectionCommand = (dir: -1 | 1): Command => (view) => {
  const hs = headingsOf(view.state);
  const head = view.state.selection.main.head;
  const i = sectionAt(hs, head);
  if (i < 0) return false;
  moveHeadingBySibling(view, i, dir, head - hs[i]!.from);
  return true;
};

export const structureKeymap: Extension = Prec.high(keymap.of([
  { key: "Shift-Alt-ArrowUp", run: moveSectionCommand(-1), preventDefault: true },
  { key: "Shift-Alt-ArrowDown", run: moveSectionCommand(1), preventDefault: true },
]));

export const structureExtension = (path: string): Extension => [structureTracker(path), structureKeymap];
