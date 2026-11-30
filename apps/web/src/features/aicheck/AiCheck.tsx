import { useEffect, useMemo, useRef, useState } from "react";
import { ExternalLink, Loader2, RefreshCw, ScanSearch, X } from "lucide-react";
import { basename, getFiles, isTextPath } from "@typst-collab/shared";
import { Dialog } from "~/ui/Dialog";
import { Popover } from "~/ui/Popover";
import { Tip } from "~/ui/Tooltip";
import { useCan } from "~/features/auth/access";
import { useSession } from "~/features/collab/hooks";
import type { CollabSession } from "~/features/collab/session";
import { editorBridge } from "~/features/editor/bridge";
import { useEditorStatus } from "~/features/editor/status";
import { useWorkspace } from "~/features/workspace/store";
import { usePhone } from "~/lib/useMedia";
import { showAiHighlights } from "./highlight";
import { DEFAULT_MAX_CHARS, DEFAULT_MIN_WORDS, firstChunk, lineColumn, locateSentences, prepareText, type Prepared, type Span } from "./prepare";
import { afterSheet, cancelCheck, checkKey, giveConsent, loadAiConfig, startCheck, useAiCheck, useConsent, type CheckError, type DetectResult, type FileCheck } from "./store";
import "./aicheck.css";

const fmt = (n: number) => n.toLocaleString("en-US");

/** The text of `path` as it is in the editor now, and the editor's selection in it (when the editor shows this file). */
function readSource(session: CollabSession, path: string): { source: string; selection: Span | null } {
  const view = editorBridge.view;
  if (view && editorBridge.path === path) {
    const s = view.state.selection.main;
    return { source: view.state.doc.toString(), selection: s.empty ? null : { from: s.from, to: s.to } };
  }
  return { source: getFiles(session.doc).get(path)?.toString() ?? "", selection: null };
}

/**
 * Where the flagged sentences are now: the range that was checked (a selection stays a selection, so a sentence that also occurs
 * elsewhere in the file is matched inside the checked part), and whether that text is still what was sent.
 */
function relocate(source: string, path: string, checked: NonNullable<FileCheck["checked"]> | undefined, sentences: readonly string[], max: number): { spans: (Span | null)[]; same: boolean } {
  const now = prepareText(source, path, checked?.range);
  const cut = checked?.truncated ? firstChunk(now, max) : now;
  return { spans: locateSentences(cut, sentences), same: !checked || cut.text === checked.text };
}

const VERDICT = {
  human: { title: "Reads as human-written", tone: "ok" },
  mixed: { title: "Mixed signals", tone: "warn" },
  ai: { title: "Likely AI-generated", tone: "ai" },
} as const;

function errorText(e: CheckError): string {
  const wait = e.retryAfterSec && e.retryAfterSec > 1 ? ` (about ${e.retryAfterSec >= 90 ? `${Math.round(e.retryAfterSec / 60)} minutes` : `${e.retryAfterSec} seconds`})` : "";
  return e.code.startsWith("rate_limited") || e.code === "busy" ? `${e.message.replace(/\.$/, "")}${/Try again in/.test(e.message) ? "" : wait}.` : e.message;
}

/* ------------------------------------------------------------------------------------------ status bar entry */

/** Status-bar button + its panel. Only exists when the server has AI check enabled and the person can edit the project. */
export function AiCheckButton() {
  const ref = useRef<HTMLButtonElement>(null);
  const info = useAiCheck((s) => s.info);
  const open = useAiCheck((s) => s.open);
  const setOpen = useAiCheck((s) => s.setOpen);
  const { canEdit } = useCan();
  const active = useWorkspace((s) => s.active);
  useEffect(() => { void loadAiConfig(); }, []);
  const available = !!info && canEdit;
  useEffect(() => { if (!available && open) setOpen(false); }, [available, open, setOpen]);
  if (!available) return null;
  return (
    <>
      <Tip label="AI check" desc="See whether a detector reads this text as AI-written" side="top">
        <button ref={ref} type="button" className="sb-btn" aria-haspopup="dialog" aria-expanded={open} aria-label="AI check" onClick={() => setOpen(!open)}>
          <ScanSearch size={13} aria-hidden="true" /><span className="ai-btn__label">AI check</span>
        </button>
      </Tip>
      <Popover open={open} onClose={() => setOpen(false)} anchor={ref} placement="top-start" label="AI check" className="ai-pop">
        {active && isTextPath(active) ? <AiCheckPanel path={active} onClose={() => setOpen(false)} /> : <p className="ai__note">Open a text file to check it.</p>}
      </Popover>
      <HighlightSync />
      <ConsentDialog />
    </>
  );
}

/* ------------------------------------------------------------------------------------------ highlights in the editor */

/** Keeps the shading in the editor in step with the last result of the file on screen (and removes it when asked to or when there is none). */
function HighlightSync() {
  const session = useSession();
  const projectId = useWorkspace((s) => s.projectId);
  const active = useWorkspace((s) => s.active);
  const highlight = useAiCheck((s) => s.highlight);
  const check = useAiCheck((s) => (projectId && active ? s.checks[checkKey(projectId, active)] : undefined));
  const result = check?.status === "done" ? check.result : undefined;
  const maxChars = useAiCheck((s) => s.info?.maxChars) ?? DEFAULT_MAX_CHARS;
  useEffect(() => {
    if (!active) return;
    let live = true;
    void editorBridge.whenActive(active).then((view) => {
      if (!live || !view) return;
      if (!result || !highlight) { showAiHighlights(view, []); return; }
      const { source } = readSource(session, active);
      const spans = relocate(source, active, check!.checked, result.flaggedSentences, maxChars).spans.filter((s): s is Span => !!s);
      showAiHighlights(view, spans);
    });
    return () => { live = false; };
  }, [session, active, result, highlight, check, maxChars]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

/* ------------------------------------------------------------------------------------------ consent */

function ConsentDialog() {
  const request = useConsent((s) => s.request);
  const info = useAiCheck((s) => s.info);
  const label = info?.label ?? "ZeroGPT";
  const done = (ok: boolean) => {
    useConsent.setState({ request: null });
    if (ok && request && info) { giveConsent(info.provider); void startCheck(request.projectId, request.prepared, request.truncated); }
    afterSheet(() => useAiCheck.getState().setOpen(true)); // back to the panel, which shows the check running (or what it was before)
  };
  return (
    <Dialog
      open={!!request} onClose={() => done(false)} title={`Send text to ${label}?`} width={440}
      footer={<><button type="button" className="btn" onClick={() => done(false)}>Cancel</button><button type="button" className="btn btn--primary" onClick={() => done(true)} autoFocus>Continue</button></>}
    >
      <p className="dialog__text">Your text is sent to {label} (a third-party service) and leaves this server. It is not stored here. We only ask this once in this browser.</p>
      {request && <p className="dialog__text ai__fine">{fmt(request.prepared.text.length)} characters, {fmt(request.prepared.words)} words{request.prepared.scope === "selection" ? ", from your selection" : ""}. </p>}
      <p className="dialog__text ai__fine"><a href="https://www.zerogpt.com/privacy-policy" target="_blank" rel="noreferrer noopener">{label} privacy policy <ExternalLink size={11} aria-hidden="true" /></a></p>
    </Dialog>
  );
}

/* ------------------------------------------------------------------------------------------ the panel */

function AiCheckPanel({ path, onClose }: { path: string; onClose(): void }) {
  const session = useSession();
  const phone = usePhone();
  const projectId = useWorkspace((s) => s.projectId)!;
  const goto = useWorkspace((s) => s.goto);
  const info = useAiCheck((s) => s.info)!;
  const key = checkKey(projectId, path);
  const check = useAiCheck((s) => s.checks[key]);
  const highlight = useAiCheck((s) => s.highlight);
  const setHighlight = useAiCheck((s) => s.setHighlight);
  const selected = useEditorStatus((s) => s.selected);
  const [rev, setRev] = useState(0);
  const max = info.maxChars || DEFAULT_MAX_CHARS, minWords = info.minWords || DEFAULT_MIN_WORDS;

  // Read when the panel opens, the file or the selection changes, or "Check again" is pressed; never while typing.
  const src = useMemo(() => readSource(session, path), [session, path, selected, rev]); // eslint-disable-line react-hooks/exhaustive-deps
  const prep = useMemo(() => prepareText(src.source, path, src.selection), [src, path]);
  const over = prep.text.length > max;
  const tooShort = prep.words < minWords;
  const chunk = useMemo<Prepared | null>(() => (over ? firstChunk(prep, max) : null), [over, prep, max]);

  const result = check?.status === "done" ? check.result : undefined;
  const found = useMemo(() => (result ? relocate(src.source, path, check?.checked, result.flaggedSentences, max) : null), [result, src.source, path, check?.checked, max]);
  const located = found?.spans ?? [];
  const stale = !!found && !found.same;
  const run = (p: Prepared, truncated: boolean) => { setRev((r) => r + 1); void startCheck(projectId, p, truncated); };
  const jump = (span: Span | null) => {
    if (!span) return;
    const a = lineColumn(src.source, span.from), b = lineColumn(src.source, span.to);
    goto({ path, line: a.line, column: a.column, endLine: b.line, endColumn: b.column });
    if (phone) onClose();
  };

  return (
    <div className="ai">
      <header className="ai__head">
        <div><h2 className="ai__title">AI check</h2><p className="ai__sub">{info.label}{info.official ? "" : " · unofficial access"}</p></div>
        <button type="button" className="icon-btn icon-btn--sm" aria-label="Close" onClick={onClose}><X size={15} aria-hidden="true" /></button>
      </header>

      <section className="ai__scope" aria-label="What will be checked">
        <div className="ai__scope-name">{prep.scope === "selection" ? "Your selection" : <>{basename(path)} <span>prose only</span></>}</div>
        <div className="ai__scope-meta tnum">{fmt(prep.words)} {prep.words === 1 ? "word" : "words"} · <span className={over ? "is-over" : ""}>{fmt(prep.text.length)} / {fmt(max)} characters</span></div>
      </section>

      {check?.status === "running" && (
        <div className="ai__running" role="status"><Loader2 size={16} className="ai__spin" aria-hidden="true" /><span>Checking…</span><button type="button" className="btn btn--sm" onClick={() => cancelCheck(projectId, path)}>Cancel</button></div>
      )}

      {check?.status === "error" && check.error && (
        <div className="ai__error" role="alert"><p>{errorText(check.error)}</p>{!over && !tooShort && <button type="button" className="btn btn--sm" onClick={() => run(prep, false)}>Try again</button>}</div>
      )}

      {result && <ResultView result={result} located={located} stale={stale} highlight={highlight} onHighlight={setHighlight} onJump={jump} />}

      {check?.status !== "running" && (
        <div className="ai__actions">
          {prep.words === 0 ? (
            <p className="ai__note">There is no prose to check here{path.endsWith(".typ") ? " (code, math and markup are left out)" : ""}.</p>
          ) : tooShort ? (
            <p className="ai__note">Too short to check. {info.label} needs at least {minWords} words; this has {prep.words}. Select more text or open a longer file.</p>
          ) : over ? (
            <>
              <p className="ai__note">This is {fmt(prep.text.length)} characters; one check takes at most {fmt(max)}. Nothing is cut unless you choose to.</p>
              <button type="button" className="btn btn--primary" disabled={!chunk || chunk.words < minWords} onClick={() => chunk && run(chunk, true)}>Check the first {fmt(chunk?.text.length ?? max)} characters</button>
              <p className="ai__note ai__fine">{prep.scope === "selection" ? "Or select a shorter passage." : "Or select a passage in the editor to check just that."}</p>
            </>
          ) : result ? (
            <button type="button" className="btn" onClick={() => run(prep, false)}><RefreshCw size={13} aria-hidden="true" /> Check again</button>
          ) : check?.status === "error" ? null : (
            <button type="button" className="btn btn--primary" onClick={() => run(prep, false)}>Check {prep.scope === "selection" ? "selection" : "this file"}</button>
          )}
          {result && check?.checked?.truncated && <p className="ai__note ai__fine">Only the first part of the file was checked.</p>}
        </div>
      )}
      <p className="ai__disclaimer">AI detectors are unreliable. Use this as a signal, not proof. Your text goes to {info.label} and is not stored on this server.</p>
    </div>
  );
}

function ResultView({ result, located, stale, highlight, onHighlight, onJump }: {
  result: DetectResult; located: (Span | null)[]; stale: boolean; highlight: boolean; onHighlight(on: boolean): void; onJump(s: Span | null): void;
}) {
  const v = VERDICT[result.verdict];
  const pct = Math.round(result.aiPercent);
  return (
    <section className={`ai__result ai__result--${v.tone}`} aria-label="Result">
      <div className="ai__score">
        <div className="ai__pct tnum"><b>{pct}</b><span>%</span></div>
        <div className="ai__verdict"><strong>{v.title}</strong><span>of the text looks AI-written to {result.provider === "zerogpt" ? "ZeroGPT" : result.provider}</span></div>
      </div>
      <div className="ai__meter" role="img" aria-label={`${pct} percent`}><i style={{ width: `${Math.max(2, Math.min(100, result.aiPercent))}%` }} /><s style={{ left: "20%" }} /><s style={{ left: "60%" }} /></div>
      <div className="ai__meter-legend" aria-hidden="true"><span>Human</span><span>Mixed</span><span>AI</span></div>
      <p className="ai__counts tnum">{fmt(result.words)} words · {fmt(result.aiWords)} flagged as AI</p>
      {stale && <p className="ai__stale">The text has changed since this check.</p>}
      {result.flaggedSentences.length > 0 ? (
        <>
          <div className="ai__list-head">
            <h3>Flagged sentences <span className="tnum">{result.flaggedSentences.length}</span></h3>
            <label className="ai__switch"><input type="checkbox" checked={highlight} onChange={(e) => onHighlight(e.target.checked)} /> Shade in editor</label>
          </div>
          <ul className="ai__list">
            {result.flaggedSentences.map((s, i) => (
              <li key={i}>
                <button type="button" className="ai__sentence" disabled={!located[i]} onClick={() => onJump(located[i] ?? null)} title={located[i] ? "Show in the editor" : "Not found in the file (it has changed, or it comes from a part that is not prose)"}>{s}</button>
              </li>
            ))}
          </ul>
        </>
      ) : <p className="ai__counts">No sentences were flagged.</p>}
    </section>
  );
}
