import { RangeSetBuilder, StateEffect, StateField, type Extension } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";
import type { Span } from "./prepare";

/**
 * A subtle shade over the sentences the detector flagged. Self-contained: it is appended to a live editor view the first time it is
 * needed (`StateEffect.appendConfig`), so no editor setup file knows about it. Edits move the ranges along; nothing is stored.
 */
const setRanges = StateEffect.define<Span[]>();
const mark = Decoration.mark({ class: "cm-aicheck" });

const field = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(setRanges)) continue;
      const b = new RangeSetBuilder<Decoration>();
      const len = tr.state.doc.length;
      for (const r of [...e.value].sort((a, c) => a.from - c.from)) if (r.from < r.to && r.to <= len) b.add(r.from, r.to, mark);
      deco = b.finish();
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const theme = EditorView.baseTheme({
  ".cm-aicheck": { backgroundColor: "color-mix(in oklch, var(--warn) 16%, transparent)", borderRadius: "2px", boxDecorationBreak: "clone" },
});

const extension: Extension = [field, theme];

/** Shade `ranges` (source offsets) in `view`; an empty list removes the shading. */
export function showAiHighlights(view: EditorView, ranges: Span[]) {
  if (view.state.field(field, false) === undefined) {
    if (!ranges.length) return;
    view.dispatch({ effects: StateEffect.appendConfig.of(extension) });
  }
  view.dispatch({ effects: setRanges.of(ranges) });
}
