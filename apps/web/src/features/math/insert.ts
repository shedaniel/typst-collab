import { snippet } from "@codemirror/autocomplete";
import type { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { formatAt } from "~/features/editor/extensions/statusPlugin";
import type { PaletteItem } from "./catalog";

export const isMathAt = (state: EditorState, pos: number) => formatAt(state, pos).mode === "math";

/** Put the selection into the first field of a template (`hat(${x})` with "v" selected → `hat(${v})`). */
export function fillFirstField(template: string, selection: string): string {
  if (!selection || selection.includes("\n") || !/\$\{[^}]*\}/.test(template)) return template;
  return template.replace(/\$\{[^}]*\}/, `\${${selection.replace(/[{}]/g, (c) => `\\${c}`)}}`);
}

/**
 * The text to insert for a palette item at `pos`: inside math just the symbol / structure (spaced so it does not glue
 * onto neighbouring identifiers), outside math the markup form (`$alpha$`, `#sym.section`, `#emoji.face`).
 */
export function itemTemplate(state: EditorState, from: number, to: number, item: PaletteItem): string {
  const math = isMathAt(state, from);
  let t = math ? item.math : item.markup;
  t = fillFirstField(t, state.sliceDoc(from, to));
  if (math) {
    const before = state.sliceDoc(Math.max(0, from - 1), from), after = state.sliceDoc(to, to + 1);
    if (/[\w.)\]"']/.test(before) && /^[\w#"]/.test(t)) t = ` ${t}`;
    if (/[\w(]/.test(after) && /[\w)"\]]$/.test(t)) t = `${t} `;
  }
  return t;
}

/** Insert a palette item into the editor at the selection (as a snippet: Tab walks the placeholders). */
export function insertItem(view: EditorView, item: PaletteItem, opts: { asChar?: boolean } = {}) {
  const { from, to } = view.state.selection.main;
  if (opts.asChar && item.char) {
    view.dispatch({ changes: { from, to, insert: item.char }, selection: { anchor: from + item.char.length }, userEvent: "input", scrollIntoView: true });
    return;
  }
  const t = itemTemplate(view.state, from, to, item);
  snippet(withEndStop(t))(view, null, from, to);
}

/** Insert plain source (no fields) in the editor, e.g. from the matrix builder. */
export function insertTemplate(view: EditorView, template: string, wrapOutsideMath = true) {
  const { from, to } = view.state.selection.main;
  const math = isMathAt(view.state, from);
  const t = math || !wrapOutsideMath ? template : template.includes("\n") ? `$ ${template} $` : `$${template}$`;
  snippet(withEndStop(t))(view, null, from, to);
}

/** A template without fields would leave the caret before the inserted text; an empty final stop puts it after. */
const withEndStop = (t: string) => (/[#$]\{[^}]*\}/.test(t) ? t : `${t}\${}`);
