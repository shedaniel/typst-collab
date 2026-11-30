import { Decoration, EditorView, ViewPlugin, keymap, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { StateEffect, StateField, type Extension } from "@codemirror/state";
import { getDictionary, getMeta } from "@typst-collab/shared";
import { currentSession } from "~/features/collab/current";
import { checkWords } from "./client";
import { browserDictionary, dictionaryFor } from "./languages";
import { scanProse, type Token } from "./scan";
import { fileKind } from "~/features/notes/kind";
import { useSpellPrefs, useSpellRuntime, type Misspelling } from "./store";

interface Mark { from: number; to: number; word: string; lang: string; kind: "spelling" | "repeat" | "space" }
const setMarks = StateEffect.define<Mark[]>();
const ignoreOnce = StateEffect.define<{ from: number; to: number }>();

const deco = (m: Mark) => Decoration.mark({ class: m.kind === "spelling" ? "cm-spell" : "cm-writing", spell: m } as never).range(m.from, m.to);

const spellField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(d, tr) {
    d = d.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setMarks)) d = Decoration.set(e.value.map(deco), true);
      if (e.is(ignoreOnce)) d = d.update({ filter: (f, t) => !(f === tr.changes.mapPos(e.value.from) && t === tr.changes.mapPos(e.value.to)) });
    }
    return d;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** word -> misspelled? per dictionary; filled in by the worker, never evicted within a session (words are small). */
const known = new Map<string, boolean>();
const pending = new Set<string>();

function dictionaryWords(): Set<string> {
  const s = currentSession.get();
  const words = new Set<string>(useSpellPrefs.getState().personal.map((w) => w.toLowerCase()));
  if (s) getDictionary(s.doc).forEach((w) => words.add(w.toLowerCase()));
  return words;
}

function projectDefaultLang(): string {
  const s = currentSession.get();
  const v = s ? getMeta(s.doc).get("spellLang") : undefined;
  return typeof v === "string" && v !== "auto" ? v : browserDictionary();
}

export function effectiveDefaultLang(): string {
  const { lang } = useSpellPrefs.getState();
  return lang !== "auto" ? lang : projectDefaultLang();
}

/** Spell and writing checks for one document. Scans in idle time; only words the worker has not seen are sent to it. */
export function spellExtension(path: string): Extension {
  const plugin = ViewPlugin.fromClass(class {
    timer = 0;
    run = 0;
    unsub: () => void;
    constructor(readonly view: EditorView) {
      this.unsub = useSpellRuntime.subscribe((s, p) => { if (s.dictVersion !== p.dictVersion) this.schedule(0); });
      const prefUnsub = useSpellPrefs.subscribe(() => this.schedule(0));
      const prev = this.unsub;
      this.unsub = () => { prev(); prefUnsub(); };
      this.schedule(200);
    }
    update(u: ViewUpdate) { if (u.docChanged) this.schedule(450); }
    schedule(ms: number) { window.clearTimeout(this.timer); this.timer = window.setTimeout(() => void this.scan(), ms); }
    async scan() {
      const view = this.view;
      const prefs = useSpellPrefs.getState();
      const rt = useSpellRuntime.getState();
      if (!prefs.enabled) { view.dispatch({ effects: setMarks.of([]) }); rt.set({ items: [], status: "off", langs: [] }); return; }
      const mine = ++this.run;
      const state = view.state;
      const tokens = scanProse(state, { defaultLang: effectiveDefaultLang(), comments: prefs.checkComments, writing: prefs.writingChecks, ignoreCaps: prefs.ignoreCaps, ignoreCamel: prefs.ignoreCamel, kind: fileKind(path) });
      const dict = dictionaryWords();
      const ignoreFile = new Set((useSpellRuntime.getState().ignoredInFile[path] ?? []).map((w) => w.toLowerCase()));
      const words = tokens.filter((t) => t.kind === "word" && t.lang);
      const need = new Map<string, Set<string>>();
      for (const t of words) {
        const key = `${t.lang}:${t.word}`;
        if (!known.has(key) && !pending.has(key)) { (need.get(t.lang!) ?? need.set(t.lang!, new Set()).get(t.lang!)!).add(t.word); }
      }
      if (need.size) {
        rt.set({ status: "checking" });
        await Promise.all([...need].map(async ([lang, set]) => {
          const list = [...set];
          list.forEach((w) => pending.add(`${lang}:${w}`));
          const bad = await checkWords(lang, list);
          list.forEach((w) => pending.delete(`${lang}:${w}`));
          if (bad === null) { useSpellRuntime.getState().set({ status: "unavailable" }); return; }
          const badSet = new Set(bad);
          for (const w of list) known.set(`${lang}:${w}`, badSet.has(w));
        }));
        if (mine !== this.run || view.state.doc !== state.doc) { this.schedule(0); return; }
      }
      const marks: Mark[] = [];
      const items: Misspelling[] = [];
      for (const t of tokens as Token[]) {
        let mark: Mark | null = null;
        if (t.kind === "word") {
          if (!t.lang || !known.get(`${t.lang}:${t.word}`)) continue;
          const lower = t.word.toLowerCase();
          if (dict.has(lower) || ignoreFile.has(lower)) continue;
          mark = { from: t.from, to: t.to, word: t.word, lang: t.lang, kind: "spelling" };
        } else mark = { from: t.from, to: t.to, word: t.word, lang: "", kind: t.kind };
        marks.push(mark);
        items.push({ ...mark, line: state.doc.lineAt(mark.from).number });
      }
      view.dispatch({ effects: setMarks.of(marks) });
      useSpellRuntime.getState().set({ items, status: "idle", langs: [...new Set(words.map((w) => w.lang!))] });
    }
    destroy() { window.clearTimeout(this.timer); this.unsub(); useSpellRuntime.getState().set({ items: [] }); }
  });

  return [spellField, plugin, keymap.of([{ key: "F7", run: (v) => jumpMisspelling(v, 1), preventDefault: true }, { key: "Shift-F7", run: (v) => jumpMisspelling(v, -1), preventDefault: true }]), spellTheme];
}

const spellTheme = EditorView.baseTheme({
  ".cm-spell": { textDecoration: "underline wavy var(--spell)", textDecorationThickness: "1px", textUnderlineOffset: "3px" },
  ".cm-writing": { textDecoration: "underline dotted var(--spell)", textDecorationThickness: "1.5px", textUnderlineOffset: "3px" },
});

export interface SpellHit { from: number; to: number; word: string; lang: string; kind: "spelling" | "repeat" | "space" }

/** The spelling/writing mark under `pos`, if any. */
export function spellHitAt(view: EditorView, pos: number): SpellHit | null {
  let hit: SpellHit | null = null;
  view.state.field(spellField, false)?.between(Math.max(0, pos - 1), pos + 1, (from, to, v) => {
    if (pos >= from && pos <= to) { const s = (v.spec as { spell?: Mark }).spell; if (s) hit = { ...s, from, to }; }
  });
  return hit;
}

export function replaceHit(view: EditorView, hit: SpellHit, text: string) {
  view.dispatch({ changes: { from: hit.from, to: hit.to, insert: text }, userEvent: "input.spellcheck" });
}

export function ignoreHitOnce(view: EditorView, hit: SpellHit) { view.dispatch({ effects: ignoreOnce.of({ from: hit.from, to: hit.to }) }); }

export function jumpMisspelling(view: EditorView, dir: 1 | -1): boolean {
  const marks: { from: number; to: number }[] = [];
  view.state.field(spellField, false)?.between(0, view.state.doc.length, (from, to) => { marks.push({ from, to }); });
  if (!marks.length) return false;
  const head = view.state.selection.main.head;
  const next = dir > 0 ? marks.find((m) => m.from > head) ?? marks[0]! : [...marks].reverse().find((m) => m.to < head) ?? marks[marks.length - 1]!;
  view.dispatch({ selection: { anchor: next.from, head: next.to }, effects: EditorView.scrollIntoView(next.from, { y: "center" }) });
  return true;
}

export { dictionaryFor };
