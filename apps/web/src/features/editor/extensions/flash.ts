import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";
import { StateEffect, StateField } from "@codemirror/state";

const flashEffect = StateEffect.define<{ from: number; to: number } | null>();
const mark = Decoration.mark({ class: "cm-flash" });

const flashField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) if (e.is(flashEffect)) deco = e.value && e.value.to > e.value.from ? Decoration.set([mark.range(e.value.from, e.value.to)]) : Decoration.none;
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

export const flashExtension = flashField;

/** Briefly highlight a range after a jump so the eye finds the destination. */
export function flashRange(view: EditorView, from: number, to: number) {
  view.dispatch({ effects: flashEffect.of({ from, to }) });
  window.setTimeout(() => { if (view.dom.isConnected) view.dispatch({ effects: flashEffect.of(null) }); }, 1400);
}
