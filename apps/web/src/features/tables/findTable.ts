import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { Found } from "~/features/editor/toolbar/constructs";
import { parseFigureTable, parseTable, type TableModel } from "./tableModel";

type Node = { name: string; from: number; to: number; parent: Node | null };

function calls(state: EditorState, pos: number, head: RegExp): Node[] {
  const out: Node[] = [];
  for (let n = syntaxTree(state).resolveInner(pos, -1) as unknown as Node | null; n; n = n.parent) {
    if (n.name === "FuncCall" && head.test(state.sliceDoc(n.from, Math.min(n.to, n.from + 24)))) out.push(n);
  }
  return out;
}

const withHash = (state: EditorState, n: Node) => (state.sliceDoc(Math.max(0, n.from - 1), n.from) === "#" ? n.from - 1 : n.from);

/** The `table(…)` call around the caret (innermost), or a figure whose body is one. */
export function tableCallRange(state: EditorState): { from: number; to: number; node: Node; figure: Node | null } | null {
  const pos = state.selection.main.head;
  const table = calls(state, pos, /^table\s*\(/)[0];
  const figure = calls(state, pos, /^figure\s*\(/)[0] ?? null;
  if (table) {
    // a figure directly wrapping this table: `figure(table(…), …)`
    const wraps = figure && figure.from < table.from && /^figure\s*\(\s*$/.test(state.sliceDoc(figure.from, table.from)) ? figure : null;
    return { from: withHash(state, wraps ?? table), to: (wraps ?? table).to, node: table, figure: wraps };
  }
  if (figure) {
    const text = state.sliceDoc(figure.from, figure.to);
    const m = /^figure\s*\(\s*table\s*\(/.exec(text);
    if (m) {
      // the caret is in the caption: find the inner table node from its start
      const inner = calls(state, figure.from + m[0].length, /^table\s*\(/)[0];
      if (inner) return { from: withHash(state, figure), to: figure.to, node: inner, figure };
    }
  }
  return null;
}

/** Existing table under the caret, parsed for editing; null when absent or not safely editable. */
export function findTableModel(view: EditorView): Found<TableModel> | null {
  const { state } = view;
  const hit = tableCallRange(state);
  if (!hit) return null;
  if (hit.figure) {
    let to = hit.figure.to;
    const label = /^\s*<([^>\s]+)>/.exec(state.sliceDoc(to, Math.min(state.doc.length, to + 120)));
    if (label) to += label[0].length;
    const data = parseFigureTable(state.sliceDoc(hit.figure.from, hit.figure.to), label?.[1] ?? "");
    return data ? { from: hit.from, to, data, source: state.sliceDoc(hit.from, to) } : null;
  }
  const data = parseTable(state.sliceDoc(hit.node.from, hit.node.to));
  return data ? { from: hit.from, to: hit.to, data, source: state.sliceDoc(hit.from, hit.to) } : null;
}

/** Caret is inside a table we could not parse: where a fresh table goes instead (after it, on its own line). */
export function unparsedTableEnd(view: EditorView): number | null {
  const hit = tableCallRange(view.state);
  if (!hit || findTableModel(view)) return null;
  let to = hit.to;
  const label = /^\s*<([^>\s]+)>/.exec(view.state.sliceDoc(to, Math.min(view.state.doc.length, to + 120)));
  if (label) to += label[0].length;
  return view.state.doc.lineAt(to).to;
}
