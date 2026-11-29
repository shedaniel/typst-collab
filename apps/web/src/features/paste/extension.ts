import { Prec, StateEffect, StateField, type Extension } from "@codemirror/state";
import { EditorView, ViewPlugin, keymap, showTooltip, type Tooltip } from "@codemirror/view";
import { ySyncAnnotation, ySyncFacet } from "y-codemirror.next";
import { editorBridge } from "~/features/editor/bridge";
import { undoManagerOf } from "~/features/editor/CodeEditor";
import { formatAt } from "~/features/editor/extensions/statusPlugin";
import { convertLatexText, latexMathToTypst, preloadLatex } from "~/features/math/latex";
import { buildTable, tableFromRows } from "~/features/tables/tableModel";
import { planPaste, type PastePlan } from "./detect";
import { htmlToTypst } from "./html";
import { markdownToTypst } from "./markdown";
import "./paste.css";

/**
 * Smart paste. Rich HTML converts to Typst immediately (chip: Undo / Plain text). LaTeX, Markdown and spreadsheet
 * data paste unchanged and a chip offers the conversion (Enter accepts, Esc keeps it, it fades after a few seconds).
 * Either way the end result is ONE undo step: the raw paste is undone through the editor's Y.UndoManager before the
 * converted text goes in (when nothing else happened in between; otherwise it is replaced in place).
 */

type OfferKind = "latex" | "markdown" | "table";
interface Offer {
  id: number;
  from: number;
  to: number;
  kind: OfferKind | "done";
  /** text that was selected before the paste (restored by Undo) */
  original: string;
  /** plain clipboard text */
  plain: string;
  plan?: PastePlan;
  inMath: boolean;
  note?: string;
  /** undo-stack depth right after our insertion; the trick only applies while it is unchanged */
  depth: number;
}

const setOffer = StateEffect.define<Offer | null>();
let nextId = 1;

const offerField = StateField.define<Offer | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setOffer)) return e.value;
    if (!value) return value;
    if (tr.docChanged) {
      // remote edits just move the range; any local edit ends the offer
      if (!tr.annotation(ySyncAnnotation) && (tr.isUserEvent("input") || tr.isUserEvent("delete") || tr.isUserEvent("undo") || tr.isUserEvent("redo"))) return null;
      value = { ...value, from: tr.changes.mapPos(value.from, -1), to: tr.changes.mapPos(value.to, 1) };
    }
    if (tr.selection) {
      const head = tr.state.selection.main.head;
      if (head < value.from || head > value.to) return null;
    }
    return value;
  },
  provide: (f) => showTooltip.compute([f], (s) => tooltipFor(s.field(f))),
});

const LABELS: Record<Offer["kind"], { title: string; accept: string; keep: string }> = {
  latex: { title: "LaTeX detected", accept: "Paste as Typst", keep: "Keep LaTeX" },
  markdown: { title: "Markdown detected", accept: "Convert to Typst", keep: "Keep as is" },
  table: { title: "Spreadsheet data", accept: "Insert as table", keep: "Keep text" },
  done: { title: "Pasted as Typst", accept: "Plain text", keep: "Undo" },
};

function tooltipFor(o: Offer | null): Tooltip | null {
  if (!o) return null;
  return {
    pos: o.to, above: false, strictSide: false, arrow: false,
    create(view) {
      const dom = document.createElement("div");
      dom.className = `paste-chip paste-chip--${o.kind}`;
      dom.setAttribute("role", "status");
      const l = LABELS[o.kind];
      const title = document.createElement("span");
      title.className = "paste-chip__title";
      title.textContent = l.title;
      dom.append(title);
      if (o.note) { const n = document.createElement("span"); n.className = "paste-chip__note"; n.textContent = o.note; dom.append(n); }
      const btn = (label: string, kbd: string | null, primary: boolean, run: () => void) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = `paste-chip__btn${primary ? " is-primary" : ""}`;
        b.textContent = label;
        if (kbd) { const k = document.createElement("kbd"); k.textContent = kbd; b.append(k); }
        b.addEventListener("mousedown", (e) => e.preventDefault());
        b.addEventListener("click", () => { run(); view.focus(); });
        return b;
      };
      if (o.kind === "done") {
        dom.append(btn("Undo", null, false, () => revert(view, o, o.original)), btn("Plain text", null, true, () => revert(view, o, o.plain)));
      } else {
        dom.append(btn(l.accept, "↵", true, () => void accept(view, o)), btn(l.keep, "Esc", false, () => dismiss(view)));
      }
      return { dom, offset: { x: 0, y: 6 } };
    },
  };
}

const dismiss = (view: EditorView) => { if (view.state.field(offerField, false)) view.dispatch({ effects: setOffer.of(null) }); };

const undoManager = (view: EditorView) => { const yt = view.state.facet(ySyncFacet)?.ytext; return yt ? undoManagerOf(yt) : null; };

/** Replace the pasted range with `text` as one undo step (see the module comment). */
function replacePaste(view: EditorView, o: Offer, text: string) {
  const um = undoManager(view);
  const pasted = view.state.sliceDoc(o.from, o.to);
  if (um && um.undoStack.length === o.depth && o.depth > 0) {
    um.undo();
    // the raw paste is gone and the previous selection text is back at o.from
    const end = o.from + o.original.length;
    if (view.state.sliceDoc(o.from, end) === o.original) {
      view.dispatch({ changes: { from: o.from, to: end, insert: text }, selection: { anchor: o.from + text.length }, userEvent: "input.paste", scrollIntoView: true, effects: setOffer.of(null) });
      um.stopCapturing();
      return;
    }
    um.redo();
  }
  if (view.state.sliceDoc(o.from, o.to) !== pasted) return;
  view.dispatch({ changes: { from: o.from, to: o.to, insert: text }, selection: { anchor: o.from + text.length }, userEvent: "input.paste", scrollIntoView: true, effects: setOffer.of(null) });
}

function revert(view: EditorView, o: Offer, text: string) { replacePaste(view, o, text); }

async function accept(view: EditorView, o: Offer) {
  let out: string | null = null;
  if (o.kind === "latex") {
    if (o.inMath) { const r = await latexMathToTypst(o.plain); out = r.error ? null : r.typst; }
    else { const r = await convertLatexText(o.plain); out = r.converted ? r.typst : null; }
  } else if (o.kind === "markdown") out = markdownToTypst(o.plain);
  else if (o.kind === "table" && o.plan?.kind === "table") out = buildTable(tableFromRows(o.plan.rows, true));
  // the offer may be gone by now (the user moved on)
  const cur = view.state.field(offerField, false);
  if (!cur || cur.id !== o.id) return;
  if (out == null) { view.dispatch({ effects: setOffer.of(null) }); return; }
  replacePaste(view, cur, out);
}

/** Insert `text` over the selection as its own undo step and return the resulting offer range. */
function insertOwnStep(view: EditorView, text: string): { from: number; to: number; original: string; depth: number } {
  const { from, to } = view.state.selection.main;
  const original = view.state.sliceDoc(from, to);
  const um = undoManager(view);
  um?.stopCapturing();
  view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length }, userEvent: "input.paste", scrollIntoView: true });
  um?.stopCapturing();
  return { from, to: from + text.length, original, depth: um?.undoStack.length ?? 0 };
}

const AUTO_DISMISS = { offer: 9000, done: 7000 };

const autoDismiss = ViewPlugin.fromClass(class {
  timer = 0;
  id = 0;
  constructor(readonly view: EditorView) {}
  update() {
    const o = this.view.state.field(offerField, false);
    if ((o?.id ?? 0) === this.id) return;
    this.id = o?.id ?? 0;
    window.clearTimeout(this.timer);
    if (!o) return;
    this.timer = window.setTimeout(() => { if (this.view.state.field(offerField, false)?.id === o.id) dismiss(this.view); }, o.kind === "done" ? AUTO_DISMISS.done : AUTO_DISMISS.offer);
  }
  destroy() { window.clearTimeout(this.timer); }
});

const handlers = EditorView.domEventHandlers({
  paste(e, view) {
    const data = e.clipboardData;
    if (!data || view.state.readOnly || view.state.selection.ranges.length > 1) return false;
    if (!(editorBridge.path ?? "").endsWith(".typ")) return false;
    const plain = data.getData("text/plain").replace(/\r\n?/g, "\n");
    const html = data.getData("text/html");
    if (!plain && !html) return false;
    // images with no text (screenshots, "copy image"): the media paste handler takes them
    if ([...data.files].some((f) => f.type.startsWith("image/")) && !plain.trim()) return false;
    const from = view.state.selection.main.from;
    const fmt = formatAt(view.state, from);
    const plan = planPaste(plain, html, { inMath: fmt.mode === "math", inCode: fmt.mode === "code" || fmt.raw });
    if (plan.kind === "plain") return false;
    if (plan.kind === "html") {
      const conv = htmlToTypst(html, plain);
      if (!conv) return false;
      e.preventDefault();
      // block constructs (headings, lists, tables, quotes) must start on their own line
      const line = view.state.doc.lineAt(from);
      const midLine = view.state.sliceDoc(line.from, from).trim() !== "";
      const text = midLine && /^(=+ |[-+] |\d+\. |#table|#quote|#line|```)/.test(conv.typst) ? `\n${conv.typst}` : conv.typst;
      const r = insertOwnStep(view, text);
      const note = conv.images.length ? `${conv.images.length} image${conv.images.length === 1 ? "" : "s"} kept as link${conv.images.length === 1 ? "" : "s"}` : undefined;
      view.dispatch({ effects: setOffer.of({ id: nextId++, ...r, kind: "done", plain, inMath: false, note }) });
      return true;
    }
    if (!plain) return false;
    e.preventDefault();
    if (plan.kind === "latex") void preloadLatex();
    const r = insertOwnStep(view, plain);
    const note = plan.kind === "table" ? `${plan.rows.length} × ${Math.max(...plan.rows.map((x) => x.length))}` : undefined;
    view.dispatch({ effects: setOffer.of({ id: nextId++, ...r, kind: plan.kind, plain, plan, inMath: fmt.mode === "math", note }) });
    return true;
  },
});

const chipKeys = Prec.highest(keymap.of([
  { key: "Enter", run: (view) => { const o = view.state.field(offerField, false); if (!o || o.kind === "done" || view.state.selection.main.head !== o.to) return false; void accept(view, o); return true; } },
  { key: "Escape", run: (view) => { if (!view.state.field(offerField, false)) return false; dismiss(view); return true; } },
]));

export const smartPaste: Extension = [offerField, autoDismiss, chipKeys, Prec.high(handlers)];
