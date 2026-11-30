import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ChevronRight, X } from "lucide-react";
import { basename } from "@typst-collab/shared";
import { Popover } from "~/ui/Popover";
import { useUi } from "~/lib/uiStore";
import { useSession } from "~/features/collab/hooks";
import { useWorkspace } from "~/features/workspace/store";
import { useEditorStatus } from "~/features/editor/status";
import { globMatch, isExcluded, MAX_GLOB_LENGTH, MAX_GLOBS, validGlob } from "./count";
import { isNotePath } from "~/features/notes/kind";
import { setExclusions, totals, useWordCount } from "./model";
import { Tip } from "~/ui/Tooltip";
import { AuthorShares, FileSplit, shareSummary, useAuthorShares } from "./AuthorShares";
import { wantShares } from "./sharesModel";
import { useCanSeeAuthorship } from "~/features/authorship/store";
import "./wordcount.css";

const fmt = (n: number) => n.toLocaleString();
const readingTime = (words: number) => { const m = Math.max(1, Math.round(words / 230)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };

/** Status-bar counter: this file, the project total and the selection; click for the breakdown. */
export function WordCounter() {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const { perFile, exclude } = useWordCount();
  const active = useWorkspace((s) => s.active);
  const selWords = useEditorStatus((s) => s.selectedWords);
  const { total } = useMemo(() => totals(perFile, exclude), [perFile, exclude]);
  const here = active ? perFile[active]?.words : undefined;
  // the breakdown by author is computed only while the card is open or the button is being looked at
  const [hover, setHover] = useState(false);
  const seeAuthors = useCanSeeAuthorship();
  useEffect(() => { wantShares(seeAuthors && (open || hover)); }, [open, hover, seeAuthors]);
  const { rows } = useAuthorShares(null, exclude);
  const summary = seeAuthors ? shareSummary(rows) : "";

  return (
    <>
      <span className="wc-wrap" onPointerEnter={() => setHover(true)} onPointerLeave={() => setHover(false)} onFocus={() => setHover(true)} onBlur={() => setHover(false)}>
        <Tip label="Word count" desc={summary || "Click for the breakdown"} side="top">
          <button ref={ref} type="button" className="sb-btn wc-btn tnum" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)} aria-label={`${selWords > 0 ? `${fmt(selWords)} selected · ` : ""}${fmt(here ?? 0)} ${here === 1 ? "word" : "words"} · ${fmt(total.words)} total. Word count: ${here ?? 0} in this file, ${total.words} in the project${summary ? `. ${summary}` : ""}`}>
            {selWords > 0 && <span className="wc-sel">{fmt(selWords)} selected ·</span>}
            <span>{fmt(here ?? 0)} {here === 1 ? "word" : "words"}</span>
            <span className="wc-total"> · {fmt(total.words)} total</span>
          </button>
        </Tip>
      </span>
      <Popover open={open} onClose={() => setOpen(false)} anchor={ref} placement="top-start" label="Word count" className="wc-pop">
        <WordCountPanel />
      </Popover>
    </>
  );
}

type SortKey = "name" | "words";

function WordCountPanel() {
  const session = useSession();
  const seeAuthors = useCanSeeAuthorship();
  const { perFile, exclude } = useWordCount();
  const active = useWorkspace((s) => s.active);
  const goto = useWorkspace((s) => s.open);
  const ui = useUi();
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "words", dir: -1 });
  const [pattern, setPattern] = useState("");
  const [patternError, setPatternError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const { total, included } = useMemo(() => totals(perFile, exclude), [perFile, exclude]);
  const here = active ? perFile[active] : undefined;

  const rows = useMemo(() => {
    const list = Object.entries(perFile).filter(([p]) => p.toLowerCase().includes(q.toLowerCase()));
    return list.sort(([an, a], [bn, b]) => sort.dir * (sort.key === "name" ? an.localeCompare(bn) : a.words - b.words) || an.localeCompare(bn));
  }, [perFile, sort, q]);

  const notePaths = Object.keys(perFile).filter(isNotePath);
  /** Another pattern (not this file's own entry) decides whether it counts, so the checkbox cannot. */
  const decidedByPattern = (p: string) => exclude.some((g) => g !== p && g !== `+${p}` && globMatch(g.startsWith("+") ? g.slice(1) : g, p) && (!isNotePath(p) ? !g.startsWith("+") : true));
  /** Ticking a file writes `path` (leave it out) or, for a note, `+path` (count it): notes are out of the total by default. */
  const toggle = (p: string) => {
    const counted = !isExcluded(p, exclude);
    const next = exclude.filter((x) => x !== p && x !== `+${p}`);
    if (counted) { if (!isNotePath(p)) next.push(p); }
    else if (isNotePath(p)) next.push(`+${p}`);
    setExclusions(session, next);
  };
  const addPattern = (e: React.FormEvent) => { e.preventDefault(); const v = pattern.trim(); if (!v) return; if (!validGlob(v) || exclude.length >= MAX_GLOBS) { setPatternError(exclude.length >= MAX_GLOBS ? `At most ${MAX_GLOBS} patterns.` : `Patterns are at most ${MAX_GLOB_LENGTH} characters.`); return; } setPatternError(null); setExclusions(session, [...exclude, v]); setPattern(""); };
  const head = (key: SortKey, label: string) => (
    <button type="button" className="wc-th" onClick={() => setSort((s) => ({ key, dir: s.key === key ? (s.dir === 1 ? -1 : 1) : key === "words" ? -1 : 1 }))} aria-sort={sort.key === key ? (sort.dir === 1 ? "ascending" : "descending") : "none"}>
      {label}{sort.key === key && (sort.dir === 1 ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
    </button>
  );

  return (
    <div className="wc">
      <div className="wc__stats">
        <Stat label="This file" words={here?.words ?? 0} chars={here?.chars ?? 0} noSpace={here?.charsNoSpace ?? 0} />
        <Stat label={`Project · ${included} ${included === 1 ? "file" : "files"}`} words={total.words} chars={total.chars} noSpace={total.charsNoSpace} extra={`≈ ${readingTime(total.words)} read`} />
      </div>

      {seeAuthors && <AuthorShares active={active} exclude={exclude} />}

      <div className="wc__tools">
        <button type="button" className="btn btn--sm" onClick={() => setExclusions(session, [...new Set([...exclude, ...Object.keys(perFile).filter((p) => !p.endsWith(".typ") && !isNotePath(p))])])}>Exclude non-.typ files</button>
        <button type="button" className="btn btn--sm" onClick={() => setExclusions(session, notePaths.length ? ["+*.md", "+*.txt"] : [])} disabled={Object.keys(perFile).every((p) => !isExcluded(p, exclude))}>Include all</button>
        <input className="input wc__filter" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter files" aria-label="Filter files" spellCheck={false} />
      </div>

      <div className="wc__table" role="table" aria-label="Words per file">
        <div className="wc__row wc__row--head" role="row"><span /> {head("name", "File")} {head("words", "Words")}<span /></div>
        <div className="wc__body">
          {rows.length === 0 && <p className="wc__none">No files match.</p>}
          {rows.map(([path, c]) => {
            const byPattern = decidedByPattern(path);
            const open_ = expanded.has(path);
            return (
              <Fragment key={path}>
                <div className={`wc__row${isExcluded(path, exclude) ? " is-off" : ""}${path === active ? " is-active" : ""}`} role="row">
                  <input type="checkbox" className="wc__check" checked={!isExcluded(path, exclude)} disabled={byPattern} onChange={() => toggle(path)} aria-label={`Include ${path}`} title={byPattern ? "Decided by a pattern below" : isNotePath(path) ? "Notes are not counted in the project total unless ticked" : undefined} />
                  <button type="button" className="wc__name" title={path} onClick={() => goto(path, { pin: true })}><span className="wc__base">{basename(path)}</span>{path.includes("/") && <span className="wc__dir">{path.slice(0, path.lastIndexOf("/"))}</span>}</button>
                  <span className="wc__num tnum">{c.words.toLocaleString()}</span>
                  <button type="button" className={`wc__exp${open_ ? " is-open" : ""}`} aria-expanded={open_} aria-label={`Who wrote ${path}`} onClick={() => setExpanded((s) => { const n = new Set(s); if (!n.delete(path)) n.add(path); return n; })}><ChevronRight size={13} /></button>
                </div>
                {open_ && <FileSplit path={path} />}
              </Fragment>
            );
          })}
        </div>
      </div>

      <form className="wc__patterns" onSubmit={addPattern}>
        <label className="field__label" htmlFor="wc-pattern">Exclude by pattern</label>
        <div className="wc__pattern-row">
          <input id="wc-pattern" className="input" value={pattern} onChange={(e) => { setPattern(e.target.value); setPatternError(null); }} placeholder="appendix/**   *.bib" maxLength={MAX_GLOB_LENGTH} aria-invalid={!!patternError} spellCheck={false} />
          <button type="submit" className="btn btn--sm" disabled={!pattern.trim()}>Add</button>
        </div>
        {patternError && <p className="field__error" role="alert">{patternError}</p>}
        {exclude.length > 0 && (
          <ul className="wc__chips">
            {exclude.map((p) => <li key={p} className="wc__chip"><code>{p}</code><button type="button" aria-label={`Remove ${p}`} onClick={() => setExclusions(session, exclude.filter((x) => x !== p))}><X size={11} /></button></li>)}
          </ul>
        )}
      </form>

      <fieldset className="wc__opts">
        <legend className="field__label">Count</legend>
        <label><input type="checkbox" checked={ui.wcComments} onChange={(e) => ui.set("wcComments", e.target.checked)} /> Comments</label>
        <label><input type="checkbox" checked={ui.wcRaw} onChange={(e) => ui.set("wcRaw", e.target.checked)} /> Code blocks</label>
        <label><input type="checkbox" checked={ui.wcMath} onChange={(e) => ui.set("wcMath", e.target.checked)} /> Math</label>
        <label><input type="checkbox" checked={ui.wcCjk} onChange={(e) => ui.set("wcCjk", e.target.checked)} /> CJK per character</label>
      </fieldset>
      <p className="wc__note">Counts visible prose in the source: markup text, headings, list items, captions and table cells. Commands, function names, strings, labels and links are not words. Notes (.md, .txt) are listed but stay out of the project total unless ticked. Exclusions are shared with everyone in the project.</p>
    </div>
  );
}

function Stat({ label, words, chars, noSpace, extra }: { label: string; words: number; chars: number; noSpace: number; extra?: string }) {
  return (
    <div className="wc__stat">
      <div className="wc__stat-label">{label}</div>
      <div className="wc__stat-words tnum">{words.toLocaleString()}<span> words</span></div>
      <div className="wc__stat-sub tnum">{chars.toLocaleString()} characters · {noSpace.toLocaleString()} without spaces{extra ? ` · ${extra}` : ""}</div>
    </div>
  );
}
