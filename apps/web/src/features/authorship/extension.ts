import { StateEffect, StateField, type Extension, type Range } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, hoverTooltip, showPanel, type DecorationSet, type Panel, type ViewUpdate } from "@codemirror/view";
import type * as Y from "yjs";
import { getAuthors, YKEY_COLLAB } from "@typst-collab/shared";
import { authorId } from "~/lib/identity";
import { agentLabel, authorResolver, computeRuns, runIndexAt, summarize, type Author, type Run } from "./attribution";
import { permanentUsers } from "./registry";
import { useAuthorAliases } from "./aliases";
import { useAuthorship, isShown, authorshipOn } from "./store";
import { useAccess } from "~/features/auth/access";
import "./authorship.css";

const setOn = StateEffect.define<boolean>();
const refreshed = StateEffect.define<null>();
const onField = StateField.define<boolean>({
  create: () => authorshipOn(),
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
  private unsubAccess: () => void;
  private unsubAliases: () => void = () => undefined;

  constructor(readonly view: EditorView, readonly ytext: Y.Text) {
    const doc = ytext.doc!;
    this.resolve = authorResolver(doc, permanentUsers(doc));
    this.unsub = useAuthorship.subscribe((s, prev) => {
      if (!this.live) return;
      if (authorshipOn() !== view.state.field(onField)) view.dispatch({ effects: setOn.of(authorshipOn()) });
      else if (s.showPeople !== prev.showPeople || s.showAgents !== prev.showAgents) this.restyle();
    });
    // the role can change while the editor is open (access loads after the first paint, or is lowered by an owner)
    this.unsubAccess = useAccess.subscribe(() => {
      if (this.live && authorshipOn() !== view.state.field(onField)) view.dispatch({ effects: setOn.of(authorshipOn()) });
    });
    ytext.observe(this.schedule);
    getAuthors(doc).observe(this.onPeople);
    this.unsubAliases = useAuthorAliases.subscribe((s, prev) => { if (s.version !== prev.version) this.onPeople(); });
    doc.getMap(YKEY_COLLAB.users).observeDeep(this.onPeople);
    if (view.state.field(onField)) queueMicrotask(() => this.recompute());
  }

  /** The `authors` map or the user mappings changed (also remotely): re-resolve names and colours and redraw. Runs are kept: nothing was re-attributed. */
  private onPeople = () => {
    this.resolve = authorResolver(this.ytext.doc!, permanentUsers(this.ytext.doc!));
    this.restyle();
    this.schedule(); // a brand-new author may have written text: the throttled recompute picks that up
  };

  restyle() {
    if (!this.live || !this.view.state.field(onField)) return;
    this.version++;
    this.view.dispatch({ effects: refreshed.of(null) });
  }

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
          if (!isShown(a.kind)) continue;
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
        if (!isShown(a.kind)) continue;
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
    this.unsubAccess();
    this.unsubAliases();
    this.ytext.unobserve(this.schedule);
    getAuthors(this.ytext.doc!).unobserve(this.onPeople);
    this.ytext.doc!.getMap(YKEY_COLLAB.users).unobserveDeep(this.onPeople);
  }
}

const BOT_SVG = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/></svg>';

/** A swatch for people, the robot for agents; both in the author's current colour. */
function authorMark(a: Author): HTMLElement {
  const el = document.createElement("span");
  if (a.kind === "human") { el.className = "cm-authors__sw"; return el; }
  el.className = "cm-authors__bot";
  el.innerHTML = BOT_SVG;
  return el;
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
    const me = authorId();
    const shown = useAuthorship.getState();
    dom.replaceChildren();
    const title = dom.appendChild(document.createElement("span"));
    title.className = "cm-authors__title";
    title.textContent = "Authorship";
    const list = dom.appendChild(document.createElement("ul"));
    list.className = "cm-authors__list";
    const rows = summarize(blame.runs, blame.resolve);
    for (const { author, chars } of rows) {
      const li = list.appendChild(document.createElement("li"));
      const isMe = author.key === me;
      li.className = `cm-authors__item${isShown(author.kind, shown) ? "" : " is-off"}`;
      li.dataset.author = author.key;
      li.style.setProperty("--ac", author.color);
      li.title = `${author.name}${isMe ? " (you)" : ""}${author.kind === "human" ? "" : ", agent"}: ${chars.toLocaleString()} characters`;
      li.appendChild(authorMark(author));
      li.appendChild(document.createElement("span")).textContent = `${author.name.replace(/ \(agent\)$/, "")}${isMe ? " (you)" : ""}`;
      if (author.kind === "agent") { const chip = li.appendChild(document.createElement("span")); chip.className = "cm-authors__chip"; chip.textContent = "agent"; }
      const pct = li.appendChild(document.createElement("span"));
      pct.className = "cm-authors__pct";
      pct.textContent = `${Math.max(1, Math.round((chars / total) * 100))}%`;
    }
    if (!rows.length) list.appendChild(document.createElement("li")).textContent = "Attributing…";
    // show / hide people and agents
    const kinds = dom.appendChild(document.createElement("span"));
    kinds.className = "cm-authors__kinds";
    for (const [kind, label, on] of [["people", "People", shown.showPeople], ["agents", "Agents", shown.showAgents]] as const) {
      const b = kinds.appendChild(document.createElement("button"));
      b.type = "button";
      b.className = "cm-authors__kind";
      b.name = kind;
      b.setAttribute("aria-pressed", String(on));
      b.title = `${on ? "Hide" : "Show"} text written by ${kind}`;
      b.textContent = label;
      b.addEventListener("click", () => useAuthorship.getState().setKind(kind, !on));
    }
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
          dom.appendChild(authorMark(a));
          dom.appendChild(document.createElement("span")).textContent = `${a.kind === "server" ? "" : "Written by "}${a.kind === "agent" && a.owner ? agentLabel(a.name, a.owner) : a.name.replace(/ \(agent\)$/, "")}${a.key === authorId() ? " (you)" : ""}`;
          if (a.kind === "agent") { const chip = dom.appendChild(document.createElement("span")); chip.className = "cm-authors__chip"; chip.textContent = "agent"; }
          return { dom };
        },
      };
    }, { hoverTime: 500 }),
  ];
}
