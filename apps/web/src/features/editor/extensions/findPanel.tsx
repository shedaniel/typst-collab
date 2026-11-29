import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { ChevronDown, ChevronRight, ChevronUp, ListChecks, Replace, ReplaceAll, X } from "lucide-react";
import { EditorSelection, type EditorState } from "@codemirror/state";
import { EditorView, runScopeHandlers, type Command, type Panel, type ViewUpdate } from "@codemirror/view";
import { SearchQuery, closeSearchPanel, findNext, findPrevious, getSearchQuery, openSearchPanel, replaceAll, replaceNext, selectMatches, setSearchQuery } from "@codemirror/search";
import { Tip } from "~/ui/Tooltip";
import "./findbar.css";

/**
 * The find / replace bar. CodeMirror's own panel is a row of native inputs and checkboxes with no way to show a match
 * count or icon toggles, so this replaces it (`search({ createPanel })`) with a React bar built from the app's tokens.
 * It keeps CodeMirror's contract: the find field is `main-field` (Mod-F focuses and selects it), the `search-panel`
 * keymap scope runs first (Esc, F3, Mod-G), and the query lives in editor state (`setSearchQuery`).
 */

/** Matches counted for "N of M"; beyond this it says "999+" so a huge document never stalls on a keystroke. */
export const COUNT_CAP = 1000;

export interface MatchCount { total: number; capped: boolean; /** 1-based, 0 when the selection is not on a match */ index: number }

export function countMatches(state: EditorState, query: SearchQuery, cap = COUNT_CAP): MatchCount {
  if (!query.search || !query.valid) return { total: 0, capped: false, index: 0 };
  const sel = state.selection.main;
  const cur = query.getCursor(state);
  let total = 0, index = 0, capped = false;
  for (let r = cur.next(); !r.done; r = cur.next()) {
    total++;
    if (!index && r.value.from === sel.from && r.value.to === sel.to) index = total;
    if (total >= cap) { capped = true; break; }
  }
  return { total, capped, index };
}

/** What the count slot says. `tone` drives the colour: a muted danger for "No results" and invalid patterns. */
export function countLabel(query: SearchQuery, c: MatchCount, regexpError: string | null): { text: string; tone: "idle" | "ok" | "none" | "error" } {
  if (!query.search) return { text: "", tone: "idle" };
  if (regexpError) return { text: "Invalid pattern", tone: "error" };
  if (!c.total) return { text: "No results", tone: "none" };
  const total = c.capped ? `${COUNT_CAP - 1}+` : String(c.total);
  if (c.index && !c.capped) return { text: `${c.index} of ${total}`, tone: "ok" };
  return { text: `${total} ${c.total === 1 && !c.capped ? "result" : "results"}`, tone: "ok" };
}

export function regexpProblem(query: SearchQuery): string | null {
  if (!query.regexp || !query.search) return null;
  try { new RegExp(query.search); return null; } catch (e) { return e instanceof Error ? e.message.replace(/^Invalid regular expression: /, "") : "Invalid regular expression"; }
}

const withQuery = (q: SearchQuery, patch: Partial<{ search: string; replace: string; caseSensitive: boolean; regexp: boolean; wholeWord: boolean }>) =>
  new SearchQuery({ search: q.search, replace: q.replace, caseSensitive: q.caseSensitive, regexp: q.regexp, wholeWord: q.wholeWord, literal: q.literal, ...patch });

/** Moves to the first match at or after the caret (wrapping) without taking focus from the field: incremental find. */
function jumpToFirstMatch(view: EditorView, query: SearchQuery) {
  if (!query.search || !query.valid) return;
  const state = view.state;
  const from = state.selection.main.from;
  let r = query.getCursor(state, from).next();
  if (r.done) r = query.getCursor(state).next();
  if (r.done) return;
  const { from: a, to: b } = r.value;
  view.dispatch({ selection: EditorSelection.single(a, b), scrollIntoView: true, userEvent: "select.search" });
}

/** Bumped when something the bar shows can have changed; the React side re-reads editor state on each bump. */
class Controller {
  version = 0;
  private listeners = new Set<() => void>();
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  snapshot = () => this.version;
  update(u: ViewUpdate) {
    const queryChanged = u.transactions.some((tr) => tr.effects.some((e) => e.is(setSearchQuery)));
    if (!(u.docChanged || u.selectionSet || queryChanged || u.startState.readOnly !== u.state.readOnly)) return;
    this.version++;
    this.listeners.forEach((l) => l());
  }
}

/** Remembered across openings: whether the Replace row is expanded. */
let replaceExpanded = false;

function FindBar({ view, ctl, root }: { view: EditorView; ctl: Controller; root: HTMLElement }) {
  useSyncExternalStore(ctl.subscribe, ctl.snapshot);
  const query = getSearchQuery(view.state);
  const readOnly = view.state.readOnly;
  const [replaceOpen, setReplaceOpen] = useState(replaceExpanded && !readOnly);
  const findRef = useRef<HTMLInputElement>(null);
  const replaceRef = useRef<HTMLInputElement>(null);
  const composing = useRef(false);

  // the editor's query is the source of truth: reflect external changes (Mod-F with a selection, search from elsewhere)
  useLayoutEffect(() => {
    const f = findRef.current, r = replaceRef.current;
    if (f && !composing.current && f.value !== query.search) f.value = query.search;
    if (r && !composing.current && r.value !== query.replace) r.value = query.replace;
  });

  // tell the sticky headings how tall the bar is, so they sit under it instead of on top of it
  useLayoutEffect(() => {
    const body = view.dom.closest<HTMLElement>(".editor__body");
    if (!body) return;
    const set = () => body.style.setProperty("--findbar-h", `${root.offsetHeight}px`);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(root);
    return () => { ro.disconnect(); body.style.removeProperty("--findbar-h"); };
  }, [view, root]);

  const count = countMatches(view.state, query);
  const problem = regexpProblem(query);
  const label = countLabel(query, count, problem);
  const noMatch = query.search !== "" && (label.tone === "none" || label.tone === "error");

  const commit = (patch: Parameters<typeof withQuery>[1], jump: boolean) => {
    const next = withQuery(getSearchQuery(view.state), patch);
    if (next.eq(getSearchQuery(view.state))) return;
    view.dispatch({ effects: setSearchQuery.of(next) });
    if (jump) jumpToFirstMatch(view, next);
  };
  const readFields = () => ({ search: findRef.current?.value ?? "", replace: replaceRef.current?.value ?? "" });

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (runScopeHandlers(view, e.nativeEvent, "search-panel")) { e.preventDefault(); return; }
    if (e.key === "Enter" && e.target === findRef.current) { e.preventDefault(); (e.shiftKey ? findPrevious : findNext)(view); }
    else if (e.key === "Enter" && e.target === replaceRef.current) { e.preventDefault(); replaceNext(view); }
  };

  const toggle = (key: "caseSensitive" | "wholeWord" | "regexp", text: string, name: string, tip: string, shortcut?: string) => (
    <Tip label={tip} shortcut={shortcut} side="bottom">
      <button type="button" className={`findbar__toggle${query[key] ? " is-on" : ""}`} aria-pressed={query[key]} aria-label={name} onClick={() => commit({ [key]: !query[key] }, true)}>{text}</button>
    </Tip>
  );

  return (
    <div className="findbar" role="search" aria-label="Find and replace" onKeyDown={onKeyDown}>
      {!readOnly && (
        <Tip label={replaceOpen ? "Hide replace" : "Show replace"} side="bottom">
          <button type="button" className="findbar__chev" aria-expanded={replaceOpen} aria-label="Toggle replace" onClick={() => { replaceExpanded = !replaceOpen; setReplaceOpen(!replaceOpen); }}>
            {replaceOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          </button>
        </Tip>
      )}
      <div className="findbar__row">
        <div className={`findbar__field${noMatch ? " is-bad" : ""}`}>
          <input
            ref={findRef} className="findbar__input" defaultValue={query.search} placeholder="Find" aria-label="Find" spellCheck={false}
            aria-invalid={label.tone === "error"} // CodeMirror's open command looks for this attribute
            {...{ "main-field": "true" }}
            onInput={(e) => { if (!composing.current) commit({ search: (e.target as HTMLInputElement).value }, true); }}
            onCompositionStart={() => { composing.current = true; }}
            onCompositionEnd={(e) => { composing.current = false; commit({ search: (e.target as HTMLInputElement).value }, true); }}
          />
          <span className="findbar__toggles">
            {toggle("caseSensitive", "Aa", "Match case", "Match case", "Mod-Alt-c")}
            {toggle("wholeWord", "ab", "Whole word", "Whole word", "Mod-Alt-w")}
            {toggle("regexp", ".*", "Regular expression", "Regular expression", "Mod-Alt-r")}
          </span>
        </div>
        <span className={`findbar__count is-${label.tone}`} role="status" aria-live="polite" title={problem ?? undefined}>{label.text}</span>
        <span className="findbar__nav">
          <Tip label="Previous match" shortcut="Shift-Enter"><button type="button" className="findbar__btn" aria-label="Previous match" onClick={() => findPrevious(view)}><ChevronUp size={16} /></button></Tip>
          <Tip label="Next match" shortcut="Enter"><button type="button" className="findbar__btn" aria-label="Next match" onClick={() => findNext(view)}><ChevronDown size={16} /></button></Tip>
          <Tip label="Select all matches" shortcut="Mod-Alt-Enter"><button type="button" className="findbar__btn findbar__btn--all" aria-label="Select all matches" onClick={() => selectMatches(view)}><ListChecks size={16} /></button></Tip>
        </span>
        <Tip label="Close" shortcut="Escape"><button type="button" className="findbar__btn findbar__close" aria-label="Close find" onClick={() => closeSearchPanel(view)}><X size={16} /></button></Tip>
      </div>
      {!readOnly && replaceOpen && (
        <div className="findbar__row findbar__row--replace">
          <div className="findbar__field">
            <input
              ref={replaceRef} className="findbar__input" defaultValue={query.replace} placeholder="Replace" aria-label="Replace" spellCheck={false}
              onInput={() => { if (!composing.current) commit({ replace: readFields().replace }, false); }}
              onCompositionStart={() => { composing.current = true; }}
              onCompositionEnd={() => { composing.current = false; commit({ replace: readFields().replace }, false); }}
            />
          </div>
          <span className="findbar__nav">
            <Tip label="Replace" shortcut="Enter"><button type="button" className="findbar__btn findbar__btn--text" aria-label="Replace" onClick={() => replaceNext(view)}><Replace size={16} /><span className="findbar__label">Replace</span></button></Tip>
            <Tip label="Replace all"><button type="button" className="findbar__btn findbar__btn--text" aria-label="Replace all" onClick={() => replaceAll(view)}><ReplaceAll size={16} /><span className="findbar__label">All</span></button></Tip>
          </span>
        </div>
      )}
    </div>
  );
}

export function createFindPanel(view: EditorView): Panel {
  const dom = document.createElement("div");
  dom.className = "findbar-host";
  const ctl = new Controller();
  const root = createRoot(dom);
  // render synchronously so `mount` can focus the field (this runs inside a user-initiated editor update)
  flushSync(() => root.render(<FindBar view={view} ctl={ctl} root={dom} />));
  const focusField = () => { const f = dom.querySelector<HTMLInputElement>("[main-field]"); f?.focus(); f?.select(); };
  return {
    dom, top: true,
    mount: focusField,
    update: (u) => ctl.update(u),
    destroy: () => queueMicrotask(() => root.unmount()),
  };
}

/** Mod-F: open the bar, or, when it is already open (even focused), focus the field and select its text. */
export const openFind: Command = (view) => {
  openSearchPanel(view);
  const f = view.dom.querySelector<HTMLInputElement>(".findbar [main-field]");
  if (f) { f.focus(); f.select(); }
  return true;
};

export const toggleSearchOption = (key: "caseSensitive" | "wholeWord" | "regexp"): Command => (view) => {
  const q = getSearchQuery(view.state);
  view.dispatch({ effects: setSearchQuery.of(withQuery(q, { [key]: !q[key] })) });
  return true;
};

/** Keys that only apply while the bar has focus (scope `search-panel`). */
export const findPanelKeymap = [
  { key: "Mod-Alt-c", run: toggleSearchOption("caseSensitive"), scope: "search-panel", preventDefault: true },
  { key: "Mod-Alt-w", run: toggleSearchOption("wholeWord"), scope: "search-panel", preventDefault: true },
  { key: "Mod-Alt-r", run: toggleSearchOption("regexp"), scope: "search-panel", preventDefault: true },
  { key: "Mod-Alt-Enter", run: ((view) => { selectMatches(view); return true; }) as Command, scope: "search-panel", preventDefault: true },
];
