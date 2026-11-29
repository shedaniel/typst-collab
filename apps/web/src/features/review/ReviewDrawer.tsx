import { useEffect, useMemo, useState } from "react";
import { ArrowRight, Check, CheckCheck, FileMinus2, FilePen, FilePlus2, FolderInput, Image as ImageIcon, Info, RotateCcw, Undo2 } from "lucide-react";
import type * as Y from "yjs";
import { getAssets, getFiles, type AgentChange, type AssetMeta } from "@typst-collab/shared";
import type { CollabSession } from "~/features/collab/session";
import { useCollaborators } from "~/features/collab/hooks";
import { useWorkspace } from "~/features/workspace/store";
import { Dialog } from "~/ui/Dialog";
import { Avatar } from "~/ui/Avatar";
import { Tip } from "~/ui/Tooltip";
import { confirmDialog } from "~/ui/confirm";
import { api } from "~/lib/api";
import { absoluteTime, relativeTime } from "~/lib/time";
import { toast, useToasts } from "~/lib/toasts";
import { blockOf, contextAround, groupChanges, hunkStates, hunksOf, type FileGroup, type HunkRef, type HunkState } from "./model";
import { REVERT_ORIGIN, mergeReports, revertGroup, revertOne, reviewUndoManager, type RevertReport } from "./revert";
import { markReviewed, useAgentChanges, useAgentSessions } from "./sessions";
import { useReview } from "./store";
import "~/features/versions/versions.css";
import "./review.css";

/** Live text of every file, refreshed (debounced) while anyone edits. */
function useLiveTexts(doc: Y.Doc): Record<string, string> {
  const read = () => { const o: Record<string, string> = {}; getFiles(doc).forEach((t, p) => (o[p] = t.toString())); return o; };
  const [live, setLive] = useState(read);
  useEffect(() => {
    let t = 0;
    const bump = () => { window.clearTimeout(t); t = window.setTimeout(() => setLive(read()), 200); };
    getFiles(doc).observeDeep(bump);
    getAssets(doc).observe(bump);
    return () => { window.clearTimeout(t); getFiles(doc).unobserveDeep(bump); getAssets(doc).unobserve(bump); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc]);
  return live;
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const SKIP_TEXT: Record<string, string> = {
  changed: "changed since", ambiguous: "can’t be placed unambiguously", "edited-since": "replaced since", "path-taken": "its old path is taken",
  "too-large": "too large to restore", gone: "no longer there", "already-reverted": "already reverted",
};

/** What "revert" would do for a group right now: revertable operations and the ones that would be skipped. */
function plan(g: FileGroup, live: Record<string, string>) {
  const refs = hunksOf(g);
  const text = live[g.path];
  const states = text === undefined ? refs.map((): HunkState => ({ kind: "changed" })) : hunkStates(text, refs);
  const revertable = states.filter((s) => s.kind === "revertable" || s.kind === "superseded").length;
  const blocked = states.filter((s) => s.kind === "changed" || s.kind === "ambiguous").length;
  const other = g.changes.filter((c) => c.kind !== "edit").length;
  return { refs, states, revertable: revertable + other, blocked };
}

export default function ReviewDrawer({ session }: { session: CollabSession }) {
  const key = useReview((s) => s.baseline);
  const close = useReview((s) => s.close);
  const sessions = useAgentSessions(session);
  const info = sessions.find((s) => s.sessionId === key || s.baselineVersionId === key);
  const sessionId = info?.sessionId ?? key;
  const log = useAgentChanges(session.projectId, sessionId);
  const live = useLiveTexts(session.doc);
  const groups = useMemo(() => groupChanges(log.changes), [log.changes]);
  const plans = useMemo(() => new Map(groups.map((g) => [g, plan(g, live)])), [groups, live]);
  const [picked, setPicked] = useState<string | null>(null);
  const current = groups.find((g) => g.path === picked) ?? groups[0];
  const agentNow = useCollaborators(session).find((p) => p.user.kind === "agent");
  const doc = session.doc;
  const agentName = info?.actor.name ?? log.changes[0]?.actor.name ?? "The agent";

  const um = useMemo(() => reviewUndoManager(doc), [doc]);
  const [canUndo, setCanUndo] = useState(false);
  useEffect(() => {
    const sync = () => setCanUndo(um.undoStack.length > 0);
    um.on("stack-item-added", sync); um.on("stack-item-popped", sync);
    return () => um.destroy();
  }, [um]);
  useEffect(() => setPicked(null), [sessionId]);

  // asset reverts want the baseline's sizes / mimes; only fetched when the session touched assets
  const [baselineAssets, setBaselineAssets] = useState<Record<string, AssetMeta> | undefined>();
  const touchesAssets = log.changes.some((c) => c.kind.startsWith("asset"));
  useEffect(() => {
    if (!touchesAssets || !sessionId) return;
    api.version(session.projectId, sessionId).then((v) => setBaselineAssets(v.assets)).catch(() => undefined);
  }, [touchesAssets, sessionId, session.projectId]);

  const finish = (r: RevertReport, what: string) => {
    const skipped = r.skipped.length ? `${plural(r.skipped.length, "change")} skipped (${[...new Set(r.skipped.map((s) => SKIP_TEXT[s.reason] ?? s.reason))].join(", ")}).` : undefined;
    if (r.applied) useToasts.getState().push({ kind: "success", title: `${what}: ${plural(r.applied, "change")} reverted`, detail: skipped, action: { label: "Undo", run: () => um.undo() } }, 7000);
    else if (skipped) toast.info("Nothing reverted", skipped);
  };

  /** Created files that people edited since: ask before deleting them. */
  const settleCreated = async (r: RevertReport) => {
    if (!r.keptCreated.length) return;
    const ok = await confirmDialog({
      title: `Delete ${r.keptCreated.length === 1 ? "a file" : `${r.keptCreated.length} files`} the agent created?`,
      message: `${r.keptCreated.join(", ")} ${r.keptCreated.length === 1 ? "was" : "were"} created by ${agentName} and edited since. Delete anyway, or keep ${r.keptCreated.length === 1 ? "it" : "them"}?`,
      confirmLabel: "Delete", danger: true,
    });
    if (!ok) return;
    doc.transact(() => r.keptCreated.forEach((p) => getFiles(doc).delete(p)), REVERT_ORIGIN);
    toast.success(`Deleted ${r.keptCreated.join(", ")}`);
  };

  const revertFile = async (g: FileGroup) => {
    um.stopCapturing();
    const r = revertGroup(doc, g, { baselineAssets });
    finish(r, g.path);
    await settleCreated(r);
  };

  const revertAll = async () => {
    const totals = groups.reduce((a, g) => { const p = plans.get(g)!; return { n: a.n + p.revertable, skip: a.skip + p.blocked }; }, { n: 0, skip: 0 });
    const ok = await confirmDialog({
      title: `Revert ${plural(totals.n, "change")} in ${plural(groups.length, "file")}?`,
      message: `Everything ${agentName} did in this session is undone, newest first.${totals.skip ? ` ${plural(totals.skip, "change")} that people edited since will be skipped and left as they are.` : ""} Edits by others are never touched. You can undo this.`,
      confirmLabel: "Revert all", danger: true,
    });
    if (!ok) return;
    um.stopCapturing();
    const r = mergeReports(groups.map((g) => revertGroup(doc, g, { baselineAssets })));
    um.stopCapturing();
    finish(r, "All agent changes");
    await settleCreated(r);
  };

  const reviewed = !!info?.reviewed;
  const toggleReviewed = () => {
    if (!info) return;
    markReviewed(session, info.baselineVersionId, !reviewed);
    if (!reviewed) { toast.success("Marked as reviewed", "The header reminder is gone for everyone."); close(); }
  };
  const goto = (path: string, line = 1) => { close(); useWorkspace.getState().goto({ path, line, column: 1 }); };

  return (
    <Dialog open={!!key} onClose={close} variant="drawer" width={1100} title={`Review ${agentName}’s changes`}>
      <div className="rv">
        <div className="rv__bar">
          {info && <Avatar identity={info.actor} size={26} />}
          <div className="rv__meta">
            <select className="input rv__pick" value={sessionId ?? ""} onChange={(e) => useReview.getState().open(e.target.value)} aria-label="Agent session">
              {sessions.map((s) => <option key={s.sessionId} value={s.sessionId}>{s.actor.name} · {relativeTime(s.startedAt)} · {plural(s.changeCount, "change")}{s.reviewed ? " · reviewed" : ""}</option>)}
            </select>
            <span className="rv__since"><Info size={12} aria-hidden="true" /> Only {agentName}’s own edits are listed. Edits by others are never included or reverted.</span>
          </div>
          {agentNow && <span className="rv__live"><span className="rv__live-dot" /> {agentNow.user.name} is editing now</span>}
          <span className="rv__spacer" />
          {canUndo && <Tip label="Undo the last revert"><button type="button" className="btn btn--sm btn--ghost" onClick={() => um.undo()}><Undo2 size={14} /> Undo</button></Tip>}
          <button type="button" className="btn btn--sm" disabled={!groups.length} onClick={() => void revertAll()}><RotateCcw size={14} /> Revert all</button>
          <button type="button" className={`btn btn--sm${reviewed ? "" : " btn--primary"}`} disabled={!info} onClick={toggleReviewed}>{reviewed ? <><CheckCheck size={14} /> Reviewed</> : <><Check size={14} /> Mark reviewed</>}</button>
        </div>

        {log.loading && !log.changes.length && <div className="vlist__loading"><span className="spinner" /> Loading the agent’s changes</div>}
        {log.error && <p className="field__error" role="alert">Couldn’t load the changes: {log.error}</p>}
        {!log.loading && !log.error && !groups.length && <div className="vcmp__same"><p className="vcmp__same-title">No changes recorded</p><p>{agentName} has not changed any file in this session yet.</p></div>}

        {groups.length > 0 && (
          <div className="vcmp__grid rv__grid">
            <nav className="vcmp__files" aria-label="Files the agent changed">
              {groups.map((g) => {
                const p = plans.get(g)!;
                return (
                  <button key={g.path} type="button" className={`vfile${current === g ? " is-active" : ""}`} onClick={() => setPicked(g.path)}>
                    <GroupIcon g={g} />
                    <span className="vfile__name" title={g.origin !== g.path ? `${g.origin} → ${g.path}` : g.path}>{g.path}</span>
                    {p.blocked > 0 && <span className="rv__dot" title={`${plural(p.blocked, "change")} edited since`} />}
                    {!g.asset && <span className="vfile__stat tnum"><span className="vfile__add">+{g.added}</span> <span className="vfile__del">−{g.removed}</span></span>}
                  </button>
                );
              })}
            </nav>
            {current && <GroupPane key={current.path} g={current} plan={plans.get(current)!} live={live[current.path]} doc={doc} um={um} onRevertFile={() => void revertFile(current)} onGoto={goto} onDone={finish} />}
          </div>
        )}
      </div>
    </Dialog>
  );
}

function GroupIcon({ g }: { g: FileGroup }) {
  if (g.asset) return <ImageIcon size={15} className="rv__st" />;
  if (g.created) return <FilePlus2 size={15} className="rv__st rv__st--add" />;
  if (g.deleted) return <FileMinus2 size={15} className="rv__st rv__st--del" />;
  if (g.origin !== g.path) return <FolderInput size={15} className="rv__st" />;
  return <FilePen size={15} className="rv__st" />;
}

const time = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit" });

function opLabel(c: AgentChange): string {
  switch (c.kind) {
    case "edit": return `Edited · ${plural(c.hunks?.length ?? 0, "hunk")}`;
    case "create": return "Created the file";
    case "delete": return "Deleted the file";
    case "move": return `Moved ${c.fromPath ?? "?"} → ${c.path}`;
    case "asset-put": return c.previousAssetHash ? "Replaced the asset" : "Uploaded the asset";
    case "asset-delete": return "Deleted the asset";
  }
}

interface PaneProps {
  g: FileGroup; plan: ReturnType<typeof plan>; live: string | undefined; doc: Y.Doc; um: Y.UndoManager;
  onRevertFile(): void; onGoto(path: string, line?: number): void; onDone(r: RevertReport, what: string): void;
}

function GroupPane({ g, plan: p, live, doc, um, onRevertFile, onGoto, onDone }: PaneProps) {
  const stateOf = new Map(p.refs.map((r, i) => [r, p.states[i]!]));
  return (
    <div className="vdiff rv__pane">
      <div className="rv__file-bar">
        <span className="rv__file-name" title={g.path}>{g.path}</span>
        <span className="rv__file-note">
          {g.origin !== g.path && <>moved from {g.origin} · </>}
          {plural(g.changes.length, "operation")}
          {p.blocked > 0 && <> · <span className="rv__warn">{p.blocked} changed since</span></>}
        </span>
        {live !== undefined && <button type="button" className="btn btn--sm btn--ghost" onClick={() => onGoto(g.path)}>Open</button>}
        <button type="button" className="btn btn--sm" onClick={onRevertFile} disabled={p.revertable === 0}><RotateCcw size={13} /> Revert agent’s changes in this file</button>
      </div>
      <div className="rv__ops">
        {g.changes.map((c) => (
          <section key={c.id} className="rv__op">
            <header className="rv__op-head"><time title={absoluteTime(c.at)} className="tnum">{time(c.at)}</time><span>{opLabel(c)}</span></header>
            {c.kind === "edit" && p.refs.filter((r) => r.change === c).map((r) => (
              <HunkCard key={r.index} r={r} state={stateOf.get(r)!} live={live} onGoto={(line) => onGoto(g.path, line)}
                onRevert={() => { um.stopCapturing(); onDone(revertOne(doc, c.path, r.hunk), "Hunk"); }} />
            ))}
            {(c.kind === "create" || c.kind === "delete") && c.content !== undefined && (
              <pre className={`rv__content rv__content--${c.kind === "create" ? "add" : "del"}`}>{c.content.split("\n").slice(0, 14).join("\n")}{c.content.split("\n").length > 14 ? "\n…" : ""}</pre>
            )}
            {c.truncated && <p className="rv__hint">The content was too large to record; this cannot be restored automatically.</p>}
            {c.kind === "move" && <p className="rv__hint"><ArrowRight size={12} aria-hidden="true" /> Reverting moves it back to {c.fromPath} (if that path is free).</p>}
          </section>
        ))}
      </div>
    </div>
  );
}

function HunkCard({ r, state, live, onRevert, onGoto }: { r: HunkRef; state: HunkState; live: string | undefined; onRevert(): void; onGoto(line: number): void }) {
  const h = r.hunk;
  const oldLines = blockOf(h.oldText, h.oldLines), newLines = blockOf(h.newText, h.newLines);
  const ctx = state.kind === "revertable" && live !== undefined ? contextAround(live, state.line, newLines.length) : null;
  const startLine = state.kind === "revertable" ? state.line : h.newStart;
  const note =
    state.kind === "revertable" ? null
    : state.kind === "superseded" ? "A later change by the agent rewrote these lines; revert that one first (or revert the whole file)."
    : state.kind === "reverted" ? "Already reverted."
    : state.kind === "ambiguous" ? "These lines occur several times; can’t tell which one to revert."
    : "Changed since — can’t revert automatically.";
  return (
    <div className={`rv__hunk rv__hunk--${state.kind}`}>
      <div className="rv__hunk-head">
        <span className="tnum">line {startLine}</span>
        {note && <span className="rv__hunk-note">{note}</span>}
        <span className="rv__spacer" />
        {(state.kind === "changed" || state.kind === "ambiguous") && <button type="button" className="btn btn--sm btn--ghost" onClick={() => onGoto(h.newStart)}>Jump to file</button>}
        {state.kind === "revertable" && <Tip label="Put the agent’s lines back to how they were"><button type="button" className="btn btn--sm" onClick={onRevert}><RotateCcw size={12} /> Revert</button></Tip>}
      </div>
      <div className="rv__lines" role="table" aria-label={`Change at line ${startLine}`}>
        {ctx?.before.map((l, i) => <Line key={`b${i}`} n={ctx.firstLine + i} kind="ctx" text={l} />)}
        {oldLines.map((l, i) => <Line key={`o${i}`} kind="del" text={l} />)}
        {newLines.map((l, i) => <Line key={`n${i}`} n={startLine + i} kind="add" text={l} />)}
        {ctx?.after.map((l, i) => <Line key={`a${i}`} n={startLine + newLines.length + i} kind="ctx" text={l} />)}
      </div>
    </div>
  );
}

const Line = ({ n, kind, text }: { n?: number; kind: "ctx" | "add" | "del"; text: string }) => (
  <div className={`rv__line rv__line--${kind}`} role="row">
    <span className="rv__ln tnum" role="cell">{n ?? ""}</span>
    <span className="rv__sign" role="cell">{kind === "add" ? "+" : kind === "del" ? "−" : " "}</span>
    <span className="rv__code" role="cell">{text || " "}</span>
  </div>
);
