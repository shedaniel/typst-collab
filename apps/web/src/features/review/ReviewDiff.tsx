import { useEffect, useRef } from "react";
import { MergeView } from "@codemirror/merge";
import { EditorState } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";
import { editorTheme } from "~/features/editor/extensions/theme";
import { typstLanguage } from "~/features/editor/extensions/language";

interface Props {
  path: string;
  base: string;
  live: string;
  /** A revert arrow was clicked for the current-side range [from, to) (offsets in `live`). */
  onRevert(from: number, to: number): void;
}

const REVERT_SVG = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-15-6.7L3 13"/></svg>';

/** Baseline (left) against the live text (right). The merge view's revert arrows are routed to `onRevert` instead of editing. */
export function ReviewDiff({ path, base, live, onRevert }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const mv = useRef<MergeView | null>(null);
  const revert = useRef(onRevert);
  revert.current = onRevert;

  useEffect(() => {
    const ext = [lineNumbers(), editorTheme, typstLanguage, EditorView.lineWrapping, EditorState.readOnly.of(true), EditorView.editable.of(false)];
    const intercept = EditorState.transactionFilter.of((tr) => {
      if (!tr.isUserEvent("revert")) return tr;
      let from = Infinity, to = -Infinity;
      tr.changes.iterChangedRanges((fA, tA) => { from = Math.min(from, fA); to = Math.max(to, tA); });
      if (from <= to) queueMicrotask(() => revert.current(from, to));
      return [];
    });
    const view = new MergeView({
      a: { doc: base, extensions: ext },
      b: { doc: live, extensions: [...ext, intercept] },
      parent: host.current!,
      highlightChanges: true,
      gutter: true,
      collapseUnchanged: { margin: 3, minSize: 6 },
      revertControls: "a-to-b",
      renderRevertControl: () => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "rv-revert";
        b.title = "Revert this change to the baseline";
        b.setAttribute("aria-label", "Revert this change");
        b.innerHTML = REVERT_SVG;
        return b;
      },
    });
    mv.current = view;
    return () => { view.destroy(); mv.current = null; };
    // live updates are applied below without rebuilding the view
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, base]);

  useEffect(() => {
    const b = mv.current?.b;
    if (!b) return;
    const cur = b.state.doc.toString();
    if (cur === live) return;
    let s = 0;
    while (s < cur.length && s < live.length && cur[s] === live[s]) s++;
    let e = 0;
    while (e < cur.length - s && e < live.length - s && cur[cur.length - 1 - e] === live[live.length - 1 - e]) e++;
    b.dispatch({ changes: { from: s, to: cur.length - e, insert: live.slice(s, live.length - e) } });
  }, [live]);

  return <div ref={host} className="vdiff__host rv-diff" />;
}
