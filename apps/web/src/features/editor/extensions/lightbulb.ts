import { GutterMarker, gutter, type EditorView } from "@codemirror/view";
import { forEachDiagnostic, setDiagnosticsEffect } from "@codemirror/lint";
import type { Extension } from "@codemirror/state";
import { spellOrQuickFix } from "../EditorContextMenu";

class Bulb extends GutterMarker {
  constructor(readonly severity: string, readonly message: string) { super(); }
  eq(o: Bulb) { return o.severity === this.severity && o.message === this.message; }
  toDOM() {
    const el = document.createElement("button");
    el.type = "button";
    el.className = `cm-bulb cm-bulb--${this.severity}`;
    el.setAttribute("aria-label", `${this.severity}: ${this.message}. Quick fixes`);
    el.title = `${this.message}\nClick for quick fixes`;
    el.innerHTML = '<svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.5a4.5 4.5 0 0 0-2.6 8.2c.4.3.6.7.6 1.2V11h4v-.1c0-.5.2-.9.6-1.2A4.5 4.5 0 0 0 8 1.5zM6 12.5h4M6.8 14.5h2.4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>';
    return el;
  }
}

/**
 * The single marker lane for diagnostics: one slim icon on lines that have problems, coloured by severity, with the
 * message on hover and quick fixes on click. (It replaces the separate lint gutter so no extra column is reserved.)
 */
export const lightbulb: Extension = gutter({
  class: "cm-bulb-gutter",
  lineMarker(view: EditorView, line) {
    let sev = "", msg = "";
    forEachDiagnostic(view.state, (d, from, to) => {
      if (from > line.to || to < line.from) return;
      if (!sev || d.severity === "error") { sev = d.severity; msg = d.message; }
    });
    return sev ? new Bulb(sev, msg) : null;
  },
  lineMarkerChange: (u) => u.transactions.some((tr) => tr.effects.some((e) => e.is(setDiagnosticsEffect))),
  domEventHandlers: {
    mousedown(view, line) { view.dispatch({ selection: { anchor: line.from } }); spellOrQuickFix(view); return true; },
  },
});
