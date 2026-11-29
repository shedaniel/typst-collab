import { canCommentNow } from "~/features/auth/access";
import { toast } from "~/lib/toasts";
import { currentIdentity, useAuthorDirectory } from "~/features/authorship/directory";
import { Facet, Prec, RangeSet, StateEffect, StateField, type EditorState, type Extension, type Range } from "@codemirror/state";
import {
  Decoration, EditorView, GutterMarker, ViewPlugin, WidgetType, gutter, hoverTooltip, showTooltip, type Command, type DecorationSet, type Tooltip,
} from "@codemirror/view";
import * as Y from "yjs";
import type { ThreadKind } from "@typst-collab/shared";
import { formatShortcut } from "~/lib/platform";
import { relativeTime } from "~/lib/time";
import { threadIndex } from "./actions";
import { isOpen, type ThreadEntry } from "./model";
import { activeThreadId, useCommentUi } from "./store";
import { plainText } from "./Markdown";
import "./comments.css";

export interface CommentsConfig { path: string; ytext: Y.Text; undoManager: Y.UndoManager }
export const commentsConfig = Facet.define<CommentsConfig, CommentsConfig | null>({ combine: (v) => v[0] ?? null });

interface Item {
  id: string;
  kind: ThreadKind;
  from: number;
  to: number;
  color: string;
  open: boolean;
  replacement: string | null; // open suggestions only
  count: number;
  entry: ThreadEntry;
}
interface Ui { active: string | null; showResolved: boolean; draft: { from: number; to: number } | null }
interface FieldValue { items: Item[]; ui: Ui }

const setItems = StateEffect.define<Item[]>();
const setUi = StateEffect.define<Ui>();

const field = StateField.define<FieldValue>({
  create: () => ({ items: [], ui: { active: null, showResolved: false, draft: null } }),
  update(v, tr) {
    let { items, ui } = v;
    if (tr.docChanged) {
      const map = (from: number, to: number) => { const f = tr.changes.mapPos(from, from === to ? -1 : 1), t = tr.changes.mapPos(to, -1); return { from: f, to: Math.max(f, t) }; };
      items = items.map((i) => ({ ...i, ...map(i.from, i.to) }));
      if (ui.draft) ui = { ...ui, draft: map(ui.draft.from, ui.draft.to) };
    }
    for (const e of tr.effects) {
      if (e.is(setItems)) items = e.value;
      else if (e.is(setUi)) ui = e.value;
    }
    return items === v.items && ui === v.ui ? v : { items, ui };
  },
});

const visible = (v: FieldValue) => v.items.filter((i) => i.open || v.ui.showResolved || v.ui.active === i.id);

// ------------------------------------------------------------------------------------------------------------- widgets

const PIN_SVG = '<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path d="M20 10c0 4.99-5.54 10.19-7.4 11.8a1 1 0 0 1-1.2 0C9.54 20.19 4 14.99 4 10a8 8 0 0 1 16 0" fill="var(--tc)" stroke="var(--paper)" stroke-width="1.5"/><circle cx="12" cy="10" r="3" fill="var(--paper)"/></svg>';

class PinWidget extends WidgetType {
  constructor(readonly id: string, readonly color: string, readonly open: boolean, readonly label: string) { super(); }
  eq(o: PinWidget) { return o.id === this.id && o.color === this.color && o.open === this.open && o.label === this.label; }
  toDOM(view: EditorView) {
    const el = document.createElement("button");
    el.type = "button";
    el.className = `cm-pin${this.open ? "" : " is-resolved"}`;
    el.style.setProperty("--tc", this.color);
    el.setAttribute("aria-label", this.label);
    el.innerHTML = PIN_SVG;
    el.addEventListener("mousedown", (e) => e.preventDefault());
    el.addEventListener("click", (e) => { e.preventDefault(); openThread(view, this.id); });
    return el;
  }
  ignoreEvent() { return true; }
}

class InsertWidget extends WidgetType {
  constructor(readonly text: string) { super(); }
  eq(o: InsertWidget) { return o.text === this.text; }
  toDOM() {
    const el = document.createElement("span");
    el.className = "cm-sugg-ins";
    el.textContent = this.text;
    return el;
  }
}

const decorations = EditorView.decorations.compute([field], (state) => {
  const v = state.field(field);
  const out: Range<Decoration>[] = [];
  for (const i of visible(v)) {
    const active = v.ui.active === i.id;
    if (i.kind === "pin") {
      out.push(Decoration.widget({ widget: new PinWidget(i.id, i.color, i.open, `Pin by ${i.entry.author?.name ?? "someone"}${i.entry.messages[0] ? `: ${i.entry.messages[0].text.slice(0, 80)}` : ""}`), side: -1 }).range(i.from));
      continue;
    }
    if (i.from === i.to) continue;
    const cls = `cm-thread${i.kind === "suggestion" ? " cm-thread--sugg" : ""}${i.open ? "" : " is-resolved"}${active ? " is-active" : ""}`;
    out.push(Decoration.mark({ class: cls, attributes: { style: `--tc: ${i.color}` } }).range(i.from, i.to));
    if (active && i.replacement !== null) {
      out.push(Decoration.mark({ class: "cm-sugg-del" }).range(i.from, i.to));
      if (i.replacement) out.push(Decoration.widget({ widget: new InsertWidget(i.replacement), side: 1 }).range(i.to));
    }
  }
  if (v.ui.draft && v.ui.draft.to > v.ui.draft.from) out.push(Decoration.mark({ class: "cm-thread is-draft" }).range(v.ui.draft.from, v.ui.draft.to));
  return Decoration.set(out, true) as DecorationSet;
});

// --------------------------------------------------------------------------------------------------------------- gutter

class CountMarker extends GutterMarker {
  constructor(readonly ids: string[], readonly color: string, readonly open: boolean, readonly pin: boolean) { super(); }
  eq(o: CountMarker) { return o.color === this.color && o.open === this.open && o.pin === this.pin && o.ids.join() === this.ids.join(); }
  toDOM() {
    const el = document.createElement("span");
    el.className = `cm-tg${this.open ? "" : " is-resolved"}`;
    el.style.setProperty("--tc", this.color);
    el.textContent = this.ids.length > 1 ? String(this.ids.length) : "";
    el.title = `${this.ids.length} ${this.pin && this.ids.length === 1 ? "pin" : this.ids.length === 1 ? "thread" : "threads"} · click to open`;
    return el;
  }
}

function lineMarkers(state: EditorState): RangeSet<GutterMarker> {
  const v = state.field(field);
  const byLine = new Map<number, Item[]>();
  for (const i of visible(v)) {
    const at = state.doc.lineAt(Math.min(i.from, state.doc.length)).from;
    byLine.set(at, [...(byLine.get(at) ?? []), i]);
  }
  const out: Range<GutterMarker>[] = [];
  for (const [at, list] of [...byLine.entries()].sort((a, b) => a[0] - b[0])) {
    const first = list.find((i) => i.open) ?? list[0]!;
    out.push(new CountMarker(list.map((i) => i.id), first.color, list.some((i) => i.open), list.every((i) => i.kind === "pin")).range(at));
  }
  return RangeSet.of(out);
}

const threadsGutter = gutter({
  class: "cm-lane cm-threads-gutter", // overlays the shared 14px marker lane (see editor.css)
  markers: (view) => lineMarkers(view.state),
  domEventHandlers: {
    mousedown(view, line, e) {
      const ev = e as MouseEvent;
      if (ev.altKey) { ev.preventDefault(); dropPin(view, line.from); return true; }
      const v = view.state.field(field);
      const hit = visible(v).filter((i) => view.state.doc.lineAt(Math.min(i.from, view.state.doc.length)).from === line.from);
      const first = hit.find((i) => i.open) ?? hit[0];
      if (!first) return false;
      ev.preventDefault();
      openThread(view, first.id);
      return true;
    },
  },
});

// --------------------------------------------------------------------------------------------------------- hover cards

function itemsAt(state: EditorState, pos: number): Item[] {
  return visible(state.field(field)).filter((i) => (i.kind === "pin" ? i.from === pos : i.from <= pos && pos <= i.to && i.from < i.to));
}

const hoverCards = hoverTooltip((view, pos) => {
  const hit = itemsAt(view.state, pos);
  const item = hit.sort((a, b) => a.to - a.from - (b.to - b.from))[0];
  if (!item) return null;
  return {
    pos: item.from, end: item.to, above: true,
    create: () => {
      const dom = buildCard(item);
      return {
        dom,
        mount: () => useCommentUi.getState().set({ hover: item.id }),
        destroy: () => { if (useCommentUi.getState().hover === item.id) useCommentUi.getState().set({ hover: null }); },
      };
    },
  };
}, { hoverTime: 320 });

function buildCard(item: Item): HTMLElement {
  const e = item.entry;
  const first = e.messages[0];
  const dom = document.createElement("div");
  dom.className = "cm-tcard";
  const head = dom.appendChild(document.createElement("div"));
  head.className = "cm-tcard__head";
  const dot = head.appendChild(document.createElement("span"));
  dot.className = "cm-tcard__dot";
  dot.style.background = item.color;
  head.appendChild(document.createElement("strong")).textContent = (first?.author ?? e.author)?.name ?? "Someone";
  const when = head.appendChild(document.createElement("span"));
  when.className = "cm-tcard__when";
  when.textContent = relativeTime(first?.createdAt ?? e.createdAt);
  if (e.kind === "suggestion") {
    const s = dom.appendChild(document.createElement("div"));
    s.className = "cm-tcard__sugg";
    s.textContent = e.suggestion?.replacement ? `Suggests: “${e.suggestion.replacement.slice(0, 120)}”` : "Suggests deleting this";
  }
  if (first) {
    const body = dom.appendChild(document.createElement("p"));
    body.className = "cm-tcard__text";
    const plain = plainText(first.text);
    body.textContent = plain.length > 220 ? `${plain.slice(0, 220)}…` : plain;
  }
  const foot = dom.appendChild(document.createElement("div"));
  foot.className = "cm-tcard__foot";
  const replies = e.messages.length - 1;
  foot.textContent = `${replies > 0 ? `${replies} ${replies === 1 ? "reply" : "replies"} · ` : ""}${item.open ? "" : "Resolved · "}Click to open`;
  return dom;
}

// ------------------------------------------------------------------------------------------------- selection mini-bar

const selectionBar = showTooltip.compute(["selection", field], (state): Tooltip | null => {
  const sel = state.selection.main;
  if (sel.empty || state.selection.ranges.length > 1 || state.field(field).ui.draft || !state.facet(commentsConfig)) return null;
  return {
    pos: sel.from, end: sel.to, above: true, strictSide: false, arrow: false,
    create: (view) => {
      const dom = document.createElement("div");
      dom.className = "cm-selbar";
      dom.setAttribute("role", "toolbar");
      dom.setAttribute("aria-label", "Selection actions");
      const add = (label: string, keys: string, kind: ThreadKind, icon: string) => {
        const b = dom.appendChild(document.createElement("button"));
        b.type = "button";
        b.className = "cm-selbar__btn";
        b.title = `${label} (${formatShortcut(keys)})`;
        b.innerHTML = `${icon}<span>${label}</span><kbd>${formatShortcut(keys)}</kbd>`;
        b.addEventListener("mousedown", (e) => e.preventDefault());
        b.addEventListener("click", () => startCompose(view, kind));
      };
      add("Comment", "Alt-m", "comment", '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/></svg>');
      add("Suggest edit", "Alt-Shift-s", "suggestion", '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.38 3.62a1 1 0 0 1 3 3L7.37 18.64a2 2 0 0 1-.86.5l-2.87.84a.5.5 0 0 1-.62-.62l.84-2.87a2 2 0 0 1 .5-.86z"/></svg>');
      return { dom, offset: { x: 0, y: 6 } };
    },
  };
});

// ----------------------------------------------------------------------------------------------------------- commands

/** Open the composer for the selection (or the word / line under the caret when nothing is selected). */
export function startCompose(view: EditorView, kind: ThreadKind, at?: number): boolean {
  const cfg = view.state.facet(commentsConfig);
  if (!cfg) return false;
  if (!canCommentNow()) { toast.info("Comments are off", "Your role on this project does not include commenting."); return true; }
  const sel = view.state.selection.main;
  let from = at ?? sel.from, to = at ?? sel.to;
  if (kind === "pin") to = from;
  else if (from === to) {
    const word = view.state.wordAt(from);
    if (word) ({ from, to } = word);
    else { const line = view.state.doc.lineAt(from); from = line.from; to = line.to; }
  }
  useCommentUi.getState().set({ popover: { type: "compose", kind, path: cfg.path, from, to, quote: view.state.sliceDoc(from, to) } });
  return true;
}

export const commentCommand: Command = (view) => startCompose(view, "comment");
export const suggestCommand: Command = (view) => startCompose(view, "suggestion");
export const pinCommand: Command = (view) => startCompose(view, "pin", view.state.selection.main.head);
const dropPin = (view: EditorView, pos: number) => startCompose(view, "pin", pos);

export function openThread(view: EditorView, id: string, focusReply = false) {
  const cfg = view.state.facet(commentsConfig);
  const item = view.state.field(field, false)?.items.find((i) => i.id === id);
  if (!cfg || !item) return;
  useCommentUi.getState().set({ popover: { type: "thread", id, path: cfg.path, pos: item.from, focusReply } });
}

/** Current (edit-mapped) position of a thread, or of the composer's draft range when `threadId` is null. */
export function anchorRange(view: EditorView, threadId: string | null): { from: number; to: number } | null {
  const v = view.state.field(field, false);
  if (!v) return null;
  if (!threadId) return v.ui.draft;
  const i = v.items.find((x) => x.id === threadId);
  return i ? { from: i.from, to: i.to } : null;
}

/** The editor's undo manager, so accepting a suggestion is one undo step there. */
export const editorUndoManager = (view: EditorView | null) => view?.state.facet(commentsConfig)?.undoManager ?? null;

// --------------------------------------------------------------------------------------------------------- live sync

const sync = ViewPlugin.fromClass(class {
  private unsubs: (() => void)[] = [];
  private live = true;
  constructor(readonly view: EditorView) {
    const cfg = view.state.facet(commentsConfig);
    if (!cfg?.ytext.doc) return;
    const ix = threadIndex(cfg.ytext.doc);
    const pushItems = () => {
      if (!this.live) return;
      const items: Item[] = ix.list.filter((e) => e.anchor.file === cfg.path && e.place && !e.place.orphaned).map((e) => ({
        id: e.id, kind: e.kind, from: Math.min(e.place!.from, view.state.doc.length), to: Math.min(e.place!.to, view.state.doc.length),
        color: e.author ? currentIdentity(e.author).color : "var(--accent)", open: isOpen(e), count: e.messages.length, entry: e,
        replacement: e.kind === "suggestion" && e.suggestion?.status === "open" ? e.suggestion.replacement : null,
      }));
      view.dispatch({ effects: setItems.of(items) });
    };
    const pushUi = () => {
      if (!this.live) return;
      const s = useCommentUi.getState();
      const p = s.popover;
      const draft = p?.type === "compose" && p.path === cfg.path ? { from: Math.min(p.from, view.state.doc.length), to: Math.min(p.to, view.state.doc.length) } : null;
      const prev = view.state.field(field).ui;
      const active = activeThreadId(s);
      const keepDraft = draft && prev.draft && p?.type === "compose" ? prev.draft : draft; // mapped through edits since the composer opened
      if (prev.active === active && prev.showResolved === s.showResolved && !!prev.draft === !!draft) return;
      view.dispatch({ effects: setUi.of({ active, showResolved: s.showResolved, draft: keepDraft }) });
    };
    this.unsubs.push(ix.subscribe(pushItems), useCommentUi.subscribe(() => queueMicrotask(pushUi)), useAuthorDirectory.subscribe(() => queueMicrotask(pushItems))); // an author's colour changed: restyle thread marks
    queueMicrotask(() => { pushItems(); pushUi(); });
  }
  destroy() { this.live = false; this.unsubs.forEach((u) => u()); }
});

/** Click inside highlighted text opens its thread (only for a plain click that leaves no selection). */
const clicks = EditorView.domEventHandlers({
  mouseup(e, view) {
    if (e.button !== 0 || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return false;
    setTimeout(() => {
      if (!view.state.selection.main.empty) return;
      const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
      if (pos == null) return;
      const hit = itemsAt(view.state, pos).filter((i) => i.kind !== "pin").sort((a, b) => a.to - a.from - (b.to - b.from))[0];
      if (hit) openThread(view, hit.id);
    }, 0);
    return false;
  },
});

/**
 * Alt-M comment, Alt-Shift-S suggest. Matched on `code`: on macOS Alt+letter types a character (µ, Í), which CodeMirror keymaps
 * deliberately do not translate back to the letter.
 */
const shortcuts = Prec.high(EditorView.domEventHandlers({
  keydown(e, view) {
    if (!e.altKey || e.metaKey || e.ctrlKey) return false;
    const cmd = e.code === "KeyM" && !e.shiftKey ? commentCommand : e.code === "KeyS" && e.shiftKey ? suggestCommand : null;
    if (!cmd) return false;
    e.preventDefault();
    return cmd(view);
  },
}));

/** Alt-click anywhere in the gutters drops a pin on that line. */
const altGutterPins = ViewPlugin.fromClass(class {
  constructor(readonly view: EditorView) { view.dom.addEventListener("mousedown", this.onDown, true); }
  onDown = (e: MouseEvent) => {
    if (!e.altKey || e.button !== 0 || !(e.target as HTMLElement).closest(".cm-gutters") || (e.target as HTMLElement).closest(".cm-threads-gutter")) return;
    const block = this.view.lineBlockAtHeight(e.clientY - this.view.documentTop);
    e.preventDefault();
    e.stopPropagation();
    dropPin(this.view, block.from);
  };
  destroy() { this.view.dom.removeEventListener("mousedown", this.onDown, true); }
});

/** Everything the editor needs for review threads. */
export function commentsExtension(cfg: CommentsConfig): Extension {
  return [
    commentsConfig.of(cfg),
    field,
    decorations,
    threadsGutter,
    hoverCards,
    selectionBar,
    sync,
    clicks,
    altGutterPins,
    shortcuts,
  ];
}
