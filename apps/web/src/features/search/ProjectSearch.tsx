import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { CaseSensitive, Regex, Replace } from "lucide-react";
import { basename, getFiles } from "@typst-collab/shared";
import type { CollabSession } from "~/features/collab/session";
import { useProjectEntries } from "~/features/collab/hooks";
import { useWorkspace } from "~/features/workspace/store";
import { FileIcon } from "~/features/files/fileIcons";
import { confirmDialog } from "~/ui/confirm";
import { Tip } from "~/ui/Tooltip";
import { toast } from "~/lib/toasts";
import "./search.css";

interface Hit { line: number; column: number; length: number; text: string; start: number }
interface FileHits { path: string; hits: Hit[] }

const MAX_HITS = 500;

function buildRegex(q: string, regex: boolean, cs: boolean): RegExp | null {
  if (!q) return null;
  try { return new RegExp(regex ? q : q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), cs ? "g" : "gi"); } catch { return null; }
}

export function ProjectSearch({ session }: { session: CollabSession }) {
  const entries = useProjectEntries(session);
  const goto = useWorkspace((s) => s.goto);
  const [query, setQuery] = useState("");
  const [replacement, setReplacement] = useState("");
  const [cs, setCs] = useState(false);
  const [regex, setRegex] = useState(false);
  const [showReplace, setShowReplace] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const deferred = useDeferredValue(query);
  const quick = useWorkspace((s) => s.quickOpen);
  const [tick, setTick] = useState(0);

  useEffect(() => { input.current?.focus(); input.current?.select(); }, []);
  // re-run when text changes anywhere
  useEffect(() => {
    const files = getFiles(session.doc);
    let t = 0;
    const bump = () => { window.clearTimeout(t); t = window.setTimeout(() => setTick((n) => n + 1), 250); };
    files.observeDeep(bump);
    bump(); // updates that landed before we subscribed (another tab, a fast sync)
    return () => { files.unobserveDeep(bump); window.clearTimeout(t); };
  }, [session]);

  const re = useMemo(() => buildRegex(deferred, regex, cs), [deferred, regex, cs]);
  const invalid = !!deferred && !re;

  const results = useMemo<{ files: FileHits[]; total: number; capped: boolean }>(() => {
    void tick; void quick;
    if (!re) return { files: [], total: 0, capped: false };
    const out: FileHits[] = [];
    let total = 0, capped = false;
    const files = getFiles(session.doc);
    for (const e of entries) {
      if (e.type !== "file") continue;
      const text = files.get(e.path)?.toString();
      if (!text) continue;
      const hits: Hit[] = [];
      let lineStart = 0, lineNo = 1;
      const lines = text.split("\n");
      for (const line of lines) {
        re.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = re.exec(line))) {
          if (m[0] === "") { re.lastIndex++; continue; }
          hits.push({ line: lineNo, column: m.index + 1, length: m[0].length, text: line, start: m.index });
          if (++total >= MAX_HITS) { capped = true; break; }
        }
        if (capped) break;
        lineStart += line.length + 1; lineNo++;
      }
      void lineStart;
      if (hits.length) out.push({ path: e.path, hits });
      if (capped) break;
    }
    return { files: out, total, capped };
  }, [re, entries, session, tick, quick]);

  const replaceAll = async () => {
    if (!re || !results.total) return;
    const ok = await confirmDialog({
      title: `Replace ${results.total}${results.capped ? "+" : ""} occurrences?`,
      message: `“${query}” becomes “${replacement}” in ${results.files.length} file${results.files.length === 1 ? "" : "s"}, for everyone in the project. You can restore a previous version if needed.`,
      confirmLabel: "Replace all",
    });
    if (!ok) return;
    const files = getFiles(session.doc);
    let n = 0;
    session.doc.transact(() => {
      for (const f of results.files) {
        const yt = files.get(f.path);
        if (!yt) continue;
        const src = yt.toString();
        const next = src.replace(new RegExp(re.source, re.flags), () => { n++; return replacement; });
        // apply as a minimal splice so collaborators' cursors survive
        let a = 0;
        while (a < src.length && a < next.length && src[a] === next[a]) a++;
        let b = 0;
        while (b < src.length - a && b < next.length - a && src[src.length - 1 - b] === next[next.length - 1 - b]) b++;
        // multiple distinct edits: rewrite the changed middle region
        yt.delete(a, src.length - a - b);
        yt.insert(a, next.slice(a, next.length - b));
      }
    }, "replace-all");
    toast.success(`Replaced ${n} occurrence${n === 1 ? "" : "s"}`);
  };

  return (
    <div className="psearch">
      <div className="psearch__head"><h2 className="panel-title">Search</h2></div>
      <div className="psearch__form">
        <div className="psearch__row">
          <input
            ref={input} className="input psearch__input" placeholder="Find in project" value={query} spellCheck={false} aria-label="Find in project" aria-invalid={invalid}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { const f = results.files[0]?.hits[0]; if (f) goto({ path: results.files[0]!.path, line: f.line, column: f.column, endLine: f.line, endColumn: f.column + f.length }); } }}
          />
          <Tip label="Match case"><button type="button" className={`icon-btn icon-btn--sm${cs ? " is-on" : ""}`} aria-pressed={cs} aria-label="Match case" onClick={() => setCs(!cs)}><CaseSensitive size={15} /></button></Tip>
          <Tip label="Regular expression"><button type="button" className={`icon-btn icon-btn--sm${regex ? " is-on" : ""}`} aria-pressed={regex} aria-label="Regular expression" onClick={() => setRegex(!regex)}><Regex size={15} /></button></Tip>
          <Tip label="Replace"><button type="button" className={`icon-btn icon-btn--sm${showReplace ? " is-on" : ""}`} aria-pressed={showReplace} aria-label="Toggle replace" onClick={() => setShowReplace(!showReplace)}><Replace size={15} /></button></Tip>
        </div>
        {showReplace && (
          <div className="psearch__row">
            <input className="input psearch__input" placeholder="Replace with" value={replacement} spellCheck={false} aria-label="Replace with" onChange={(e) => setReplacement(e.target.value)} />
            <button type="button" className="btn btn--sm" disabled={!results.total} onClick={() => void replaceAll()}>Replace all</button>
          </div>
        )}
        {invalid && <p className="field__error">That isn’t a valid regular expression.</p>}
      </div>
      <div className="psearch__results" role="tree" aria-label="Search results">
        {deferred && !invalid && results.total === 0 && <p className="psearch__none">No matches for “{deferred}”.</p>}
        {results.files.map((f) => (
          <div key={f.path} className="psearch__file" role="group">
            <div className="psearch__file-head"><FileIcon path={f.path} /><span className="psearch__file-name" title={f.path}>{basename(f.path)}</span><span className="badge">{f.hits.length}</span></div>
            {f.hits.map((h, i) => (
              <button key={i} type="button" role="treeitem" className="psearch__hit" onClick={() => goto({ path: f.path, line: h.line, column: h.column, endLine: h.line, endColumn: h.column + h.length })}>
                <span className="psearch__ln tnum">{h.line}</span>
                <span className="psearch__text">
                  {h.text.slice(Math.max(0, h.start - 24), h.start)}<mark>{h.text.slice(h.start, h.start + h.length)}</mark>{h.text.slice(h.start + h.length, h.start + h.length + 80)}
                </span>
              </button>
            ))}
          </div>
        ))}
        {results.capped && <p className="psearch__hint">Showing the first {MAX_HITS} matches. Narrow the search to see the rest.</p>}
      </div>
    </div>
  );
}
