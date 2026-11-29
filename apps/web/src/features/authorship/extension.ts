import { StateEffect, StateField, type Extension, type Range } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, hoverTooltip, showPanel, type DecorationSet, type Panel, type ViewUpdate } from "@codemirror/view";
import type * as Y from "yjs";
import { getAuthors, YKEY_COLLAB } from "@typst-collab/shared";
import { useIdentity } from "~/lib/identity";
import { authorResolver, computeRuns, runIndexAt, summarize, type Author, type Run } from "./attribution";
import { permanentUsers } from "./registry";
import { useAuthorship } from "./store";
import "./authorship.css";

const setOn = StateEffect.define<boolean>();
const refreshed = StateEffect.define<null>();
const onField = StateField.define<boolean>({
  create: () => useAuthorship.getState().enabled,
  update: (v, tr) => tr.effects.reduce((acc, e) => (e.is(setOn) ? e.value : acc), v),
});

/** Recompute at most this often while people type (a full walk of the Y.Text + a doc snapshot). */
const THROTTLE_MS = 350;

class Blame {
  runs: Run[] = [];
  resolve: (client: number) => Author;
  decorations: DecorationSet = Decoration.none;
  version = 0;
  private timer = 0;
  private last = 0;
  private live = true;
  private unsub: () => void;

  constructor(readonly view: EditorView, readonly ytext: Y.Text) {
    const doc = ytext.doc!;
    this.resolve = authorResolver(doc, permanentUsers(doc));
    this.unsub = useAuthorship.subscribe((s) => { if (this.live && s.enabled !== view.state.field(onField)) view.dispatch({ effects: setOn.of(s.enabled) }); });
    ytext.observe(this.schedule);
    getAuthors(doc).observe(this.onPeople);
    doc.getMap(YKEY_COLLAB.users).observeDeep(this.onPeople);
    if (view.state.field(onField)) queueMicrotask(() => this.recompute());
  }

  private onPeople = () => { this.resolve = authorResolver(this.ytext.doc!, permanentUsers(this.ytext.doc!)); this.schedule(); };

  schedule = () => {
    if (!this.live || !this.view.state.field(onField) || this.timer) return;
    const wait = Math.max(0, THROTTLE_MS - (Date.now() - this.last));
    this.timer = window.setTimeout(() => { this.timer = 0; this.recompute(); }, wait);
  };

  recompute() {
    if (!this.live || !this.view.state.field(onField)) return;
    this.last = Date.now();
    const runs = computeRuns(this.ytext);
    // the Y.Text may be a few keystrokes ahead of / behind the editor; only use it when they agree
    if ((runs[runs.length - 1]?.to ?? 0) !== this.view.state.doc.length) { this.schedule(); return; }
    this.runs = runs;
    this.version++;
    this.view.dispatch({ effects: refreshed.of(null) });
  }

  update(u: ViewUpdate) {
    const on = u.state.field(onField);
    if (on !== u.startState.field(onField)) { if (on) queueMicrotask(() => this.recompute()); else { this.runs = []; this.version++; } }
    if (u.docChanged && this.runs.length) {
      this.runs = this.runs
        .map((r) => ({ ...r, from: u.changes.mapPos(r.from, 1), to: u.changes.mapPos(r.to, -1) }))
        .filter((r) => r.to > r.from);
    }
    if (on && (u.docChanged || u.viewportChanged || u.transactions.some((t) => t.effects.some((e) => e.is(refreshed) || e.is(setOn))))) this.build();
    else if (!on && this.decorations !== Decoration.none) this.decorations = Decoration.none;
  }

  private build() {
    const out: Range<Decoration>[] = [];
    const doc = this.view.state.doc;
    for (const { from, to } of this.view.visibleRanges) {
      // line bars: the author with most characters on each visible line
      for (let pos = from; pos <= to;) {
        const line = doc.lineAt(pos);
        const tally = new Map<string, { a: Author; n: number }>();
        for (let i = runIndexAt(this.runs, line.from); i < this.runs.length && this.runs[i]!.from < line.to; i++) {
          const r = this.runs[i]!, a = this.resolve(r.client);
          const n = Math.min(r.to, line.to) - Math.max(r.from, line.from);
          const t = tally.get(a.key) ?? { a, n: 0 };
          t.n += n;
          tally.set(a.key, t);
        }
        const top = [...tally.values()].sort((x, y) => y.n - x.n)[0];
        if (top) out.push(Decoration.line({ attributes: { class: "cm-author-line", style: `--ac: ${top.a.color}` } }).range(line.from));
        pos = line.to + 1;
      }
      for (let i = runIndexAt(this.runs, from); i < this.runs.length && this.runs[i]!.from < to; i++) {
        const r = this.runs[i]!, a = this.resolve(r.client);
        const s = Math.max(r.from, from), e = Math.min(r.to, to);
        if (e > s) out.push(Decoration.mark({ class: "cm-author", attributes: { style: `--ac: ${a.color}` } }).range(s, e));
      }
    }
    this.decorations = Decoration.set(out, true);
  }

  authorAt(pos: number): Author | null {
    const r = this.runs[runIndexAt(this.runs, pos)];
    return r && r.from <= pos ? this.resolve(r.client) : null;
  }

  destroy() {
    this.live = false;
    window.clearTimeout(this.timer);
    this.unsub();
    this.ytext.unobserve(this.schedule);
    getAuthors(this.ytext.doc!).unobserve(this.onPeople);
    this.ytext.doc!.getMap(YKEY_COLLAB.users).unobserveDeep(this.onPeople);
  }
}

function legend(view: EditorView, plugin: ViewPlugin<Blame>): Panel {
  const dom = document.createElement("div");
  dom.className = "cm-authors";
  let seen = -1;
  const render = () => {
    const blame = view.plugin(plugin);
    if (!blame || blame.version === seen) return;
    seen = blame.version;
    const total = blame.runs.reduce((n, r) => n + r.to - r.from, 0) || 1;
    const me = useIdentity.getState().identity.name;
    dom.replaceChildren();
    const title = dom.appendChild(document.createElement("span"));
    title.className = "cm-authors__title";
    title.textContent = "Authorship";
    const list = dom.appendChild(document.createElement("ul"));
    list.className = "cm-authors__list";
    const rows = summarize(blame.runs, blame.resolve);
    for (const { author, chars } of rows) {
      const li = list.appendChild(document.createElement("li"));
      li.className = "cm-authors__item";
      li.style.setProperty("--ac", author.color);
      li.title = `${author.name}${author.key === me ? " (you)" : ""}: ${chars.toLocaleString()} characters`;
      li.appendChild(document.createElement("span")).className = "cm-authors__sw";
      li.appendChild(document.createElement("span")).textContent = `${author.name}${author.key === me ? " (you)" : ""}`;
      const pct = li.appendChild(document.createElement("span"));
      pct.className = "cm-authors__pct";
      pct.textContent = `${Math.max(1, Math.round((chars / total) * 100))}%`;
    }
    if (!rows.length) list.appendChild(document.createElement("li")).textContent = "Attributing…";
    const close = dom.appendChild(document.createElement("button"));
    close.type = "button";
    close.className = "cm-authors__close";
    close.textContent = "Hide";
    close.title = "Hide authorship";
    close.addEventListener("click", () => useAuthorship.getState().set(false));
  };
  render();
  return { dom, update: render };
}

/** "Show authorship": tints text by the person who wrote it, with a bar per line, a hover name and a legend. */
export function authorshipExtension(ytext: Y.Text): Extension {
  const plugin = ViewPlugin.define((view) => new Blame(view, ytext), { decorations: (v) => v.decorations });
  return [
    onField,
    plugin,
    showPanel.compute([onField], (state) => (state.field(onField) ? (view) => legend(view, plugin) : null)),
    hoverTooltip((view, pos) => {
      if (!view.state.field(onField)) return null;
      const a = view.plugin(plugin)?.authorAt(pos);
      if (!a) return null;
      return {
        pos, above: true,
        create: () => {
          const dom = document.createElement("div");
          dom.className = "cm-author-tip";
          dom.style.setProperty("--ac", a.color);
          dom.appendChild(document.createElement("span")).className = "cm-authors__sw";
          dom.appendChild(document.createElement("span")).textContent = `${a.kind === "server" ? "" : "Written by "}${a.name}${a.key === useIdentity.getState().identity.name ? " (you)" : ""}`;
          return { dom };
        },
      };
    }, { hoverTime: 500 }),
  ];
}
