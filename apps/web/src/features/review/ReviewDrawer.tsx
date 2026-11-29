import { useEffect, useMemo, useState } from "react";
import { Bot, Check, CheckCheck, FileMinus2, FilePlus2, ImageOff, RotateCcw, Undo2 } from "lucide-react";
import * as Y from "yjs";
import { getAssets, getFiles, type AssetMeta, type Version } from "@typst-collab/shared";
import type { CollabSession } from "~/features/collab/session";
import { useCollaborators } from "~/features/collab/hooks";
import { useWorkspace } from "~/features/workspace/store";
import { FileIcon } from "~/features/files/fileIcons";
import { authorResolver, computeRuns, humansIn } from "~/features/authorship/attribution";
import { permanentUsers } from "~/features/authorship/registry";
import { Dialog } from "~/ui/Dialog";
import { Avatar } from "~/ui/Avatar";
import { Tip } from "~/ui/Tooltip";
import { confirmDialog } from "~/ui/confirm";
import { api } from "~/lib/api";
import { useAsync } from "~/lib/useAsync";
import { absoluteTime, relativeTime } from "~/lib/time";
import { toast, useToasts } from "~/lib/toasts";
import { diffAssets, diffFiles, hunks, type FileChange } from "./model";
import { anchorHunks, removePath, restoreAsset, restoreFile, reviewUndoManager, revertHunks, type RevertResult } from "./revert";
import { markReviewed, useAgentSessions } from "./sessions";
import { useReview } from "./store";
import { ReviewDiff } from "./ReviewDiff";
import "~/features/versions/versions.css";
import "./review.css";

interface Live { files: Record<string, string>; assets: Record<string, AssetMeta> }

function readLive(doc: Y.Doc): Live {
  const files: Record<string, string> = {}, assets: Record<string, AssetMeta> = {};
  getFiles(doc).forEach((t, p) => (files[p] = t.toString()));
  getAssets(doc).forEach((m, p) => (assets[p] = m));
  return { files, assets };
}

/** The project as it is now, refreshed (debounced) while anyone edits. */
function useLive(doc: Y.Doc, enabled: boolean): Live {
  const [live, setLive] = useState(() => readLive(doc));
  useEffect(() => {
    if (!enabled) return;
    let t = 0;
    const bump = () => { window.clearTimeout(t); t = window.setTimeout(() => setLive(readLive(doc)), 250); };
    setLive(readLive(doc));
    getFiles(doc).observeDeep(bump);
    getAssets(doc).observe(bump);
    return () => { window.clearTimeout(t); getFiles(doc).unobserveDeep(bump); getAssets(doc).unobserve(bump); };
  }, [doc, enabled]);
  return live;
}

/** People (not the server / agents) who typed characters in a range of `path`, as of now. */
function humanCheck(doc: Y.Doc, path: string) {
  const ytext = getFiles(doc).get(path);
  if (!ytext) return () => [] as string[];
  const runs = computeRuns(ytext), resolve = authorResolver(doc, permanentUsers(doc));
  return (from: number, to: number) => humansIn(runs, resolve, from, to);
}

const lineOf = (text: string, pos: number) => { let n = 1; for (let i = 0; i < pos && i < text.length; i++) if (text.charCodeAt(i) === 10) n++; return n; };

export default function ReviewDrawer({ session }: { session: CollabSession }) {
  const baseline = useReview((s) => s.baseline);
  const close = useReview((s) => s.close);
  const sessions = useAgentSessions(session);
  const info = sessions.find((s) => s.baseline === baseline);
  const version = useAsync<Version | null>(() => (baseline ? api.version(session.projectId, baseline) : Promise.resolve(null)), [baseline, session.projectId]);
  const live = useLive(session.doc, !!baseline);
  const [picked, setPicked] = useState<string | null>(null);
  const people = useCollaborators(session);
  const agentNow = people.find((p) => p.user.kind === "agent");
  const um = useMemo(() => (baseline ? reviewUndoManager(session.doc) : null), [session, baseline]);
  const [canUndo, setCanUndo] = useState(false);
  useEffect(() => {
    if (!um) return;
    const sync = () => setCanUndo(um.undoStack.length > 0);
    um.on("stack-item-added", sync); um.on("stack-item-popped", sync);
    return () => um.destroy();
  }, [um]);
  useEffect(() => setPicked(null), [baseline]);

  const base = version.data;
  const changes = useMemo(() => (base ? diffFiles(base.files, live.files) : []), [base, live]);
  const assetChanges = useMemo(() => (base ? diffAssets(base.assets, live.assets) : []), [base, live]);
  const current = changes.find((c) => c.path === picked) ?? changes[0];
  const doc = session.doc;

  const undoToast = (title: string, detail?: string) => useToasts.getState().push({ kind: "success", title, detail, action: um ? { label: "Undo", run: () => um.undo() } : undefined }, 7000);
  const report = (res: RevertResult[], what: string) => {
    const applied = res.reduce((n, r) => n + r.applied, 0);
    const skipped = res.flatMap((r) => r.skipped);
    const by = [...new Set(skipped.flatMap((s) => s.check.by ?? []))];
    if (applied) undoToast(`${what}: ${applied} change${applied === 1 ? "" : "s"} reverted`, skipped.length ? `${skipped.length} skipped — ${by.length ? `edited since by ${by.join(", ")}` : "changed since"}.` : undefined);
    else if (skipped.length) toast.info("Nothing reverted", `${skipped.length} change${skipped.length === 1 ? " was" : "s were"} ${by.length ? `edited since by ${by.join(", ")}` : "changed since"}; they are kept.`);
  };

  /** Revert one file completely (hunk by hunk, keeping later human edits). */
  const revertFile = (c: FileChange): RevertResult => {
    if (!base) return { applied: 0, skipped: [] };
    if (c.status === "removed") { restoreFile(doc, c.path, base.files[c.path] ?? ""); return { applied: 1, skipped: [] }; }
    const text = getFiles(doc).get(c.path);
    if (!text) return { applied: 0, skipped: [] };
    const check = humanCheck(doc, c.path);
    if (c.status === "added") {
      const by = check(0, text.length);
      if (by.length) return { applied: 0, skipped: [{ hunk: anchorHunks(text, hunks("", text.toString()))[0]!, check: { ok: false, reason: "human", by } }] };
      removePath(doc, c.path);
      return { applied: 1, skipped: [] };
    }
    return revertHunks(doc, c.path, anchorHunks(text, hunks(base.files[c.path] ?? "", text.toString())), check);
  };

  const revertRange = (path: string, from: number, to: number) => {
    const text = getFiles(doc).get(path);
    const before = base?.files[path];
    if (!text || before === undefined) return;
    const picked = hunks(before, text.toString()).filter((h) => (h.fromB < to && h.toB > from) || (h.fromB === h.toB && h.fromB >= from && h.fromB <= to));
    const anchored = anchorHunks(text, picked);
    um?.stopCapturing();
    const res = revertHunks(doc, path, anchored, humanCheck(doc, path));
    if (res.applied) undoToast("Change reverted");
    const human = res.skipped.filter((s) => s.check.reason === "human");
    if (human.length) {
      useToasts.getState().push({
        kind: "info", title: "Edited since — not reverted", detail: `${human[0]!.check.by?.join(", ")} changed this after the agent. Reverting would undo their edit too.`,
        action: { label: "Revert anyway", run: () => { const r = revertHunks(doc, path, human.map((s) => s.hunk), () => [], true); if (r.applied) undoToast("Change reverted"); } },
      }, 9000);
    } else if (res.skipped.length) toast.info("Changed since — not reverted", "This text changed while you were looking. Review it again.");
  };

  const revertAll = async () => {
    const ok = await confirmDialog({
      title: "Revert all agent changes?",
      message: "Every change since the snapshot is undone, file by file. Changes people made since are kept and listed. You can undo this.",
      confirmLabel: "Revert all", danger: true,
    });
    if (!ok || !base) return;
    um?.stopCapturing();
    const res = changes.map(revertFile);
    for (const a of assetChanges) {
      if (a.status === "removed" || a.status === "changed") restoreAsset(doc, a.path, base.assets[a.path]!);
      else if (a.status === "added") removePath(doc, a.path);
      else if (a.status === "renamed" && a.from) { removePath(doc, a.path); restoreAsset(doc, a.from, base.assets[a.from]!); }
    }
    um?.stopCapturing();
    report(res, "All agent changes");
  };

  const reviewed = !!info?.reviewed;
  const toggleReviewed = () => {
    if (!baseline) return;
    markReviewed(session, baseline, !reviewed);
    if (!reviewed) { toast.success("Marked as reviewed", "The header reminder is gone for everyone."); close(); }
  };

  const title = info ? `Review ${info.agentName}’s changes` : "Review agent changes";
  return (
    <Dialog open={!!baseline} onClose={close} variant="drawer" width={1180} title={title}>
      <div className="rv">
        <div className="rv__bar">
          {info?.agent && <Avatar identity={info.agent} size={26} />}
          <div className="rv__meta">
            <select className="input rv__pick" value={baseline ?? ""} onChange={(e) => useReview.getState().open(e.target.value)} aria-label="Agent session">
              {sessions.map((s) => <option key={s.baseline} value={s.baseline}>{s.agentName} · {relativeTime(s.at)}{s.reviewed ? " · reviewed" : ""}</option>)}
            </select>
            <span className="rv__since">Changes since the snapshot of {info ? absoluteTime(info.at) : "…"}</span>
          </div>
          {agentNow && <span className="rv__live"><span className="rv__live-dot" /> {agentNow.user.name} is editing now</span>}
          <span className="rv__spacer" />
          {canUndo && <Tip label="Undo the last revert"><button type="button" className="btn btn--sm btn--ghost" onClick={() => um?.undo()}><Undo2 size={14} /> Undo</button></Tip>}
          <button type="button" className="btn btn--sm" disabled={!changes.length && !assetChanges.length} onClick={() => void revertAll()}><RotateCcw size={14} /> Revert all</button>
          <button type="button" className={`btn btn--sm${reviewed ? "" : " btn--primary"}`} onClick={toggleReviewed}>{reviewed ? <><CheckCheck size={14} /> Reviewed</> : <><Check size={14} /> Mark reviewed</>}</button>
        </div>

        {version.loading && !base && <div className="vlist__loading"><span className="spinner" /> Loading the snapshot</div>}
        {version.error && <p className="field__error" role="alert">Couldn’t load the snapshot: {version.error.message}</p>}
        {base && !changes.length && !assetChanges.length && (
          <div className="vcmp__same"><p className="vcmp__same-title">Nothing left to review</p><p>The project matches the snapshot taken before the agent started.</p></div>
        )}

        {base && (changes.length > 0 || assetChanges.length > 0) && (
          <div className="vcmp__grid rv__grid">
            <nav className="vcmp__files" aria-label="Changed files">
              {changes.map((c) => (
                <button key={c.path} type="button" className={`vfile${current?.path === c.path ? " is-active" : ""}`} onClick={() => setPicked(c.path)}>
                  {c.status === "added" ? <FilePlus2 size={15} className="rv__st rv__st--add" /> : c.status === "removed" ? <FileMinus2 size={15} className="rv__st rv__st--del" /> : <FileIcon path={c.path} />}
                  <span className="vfile__name" title={c.path}>{c.path}</span>
                  <span className="vfile__stat tnum"><span className="vfile__add">+{c.added}</span> <span className="vfile__del">−{c.removed}</span></span>
                </button>
              ))}
              {assetChanges.length > 0 && (
                <div className="rv__assets">
                  <p className="rv__assets-title">Assets</p>
                  {assetChanges.map((a) => (
                    <div key={a.path} className="rv__asset">
                      <span className={`badge${a.status === "removed" ? " badge--error" : a.status === "added" ? " badge--accent" : ""}`}>{a.status}</span>
                      <span className="vfile__name" title={a.from ? `${a.from} → ${a.path}` : a.path}>{a.from ? `${a.from} → ${a.path}` : a.path}</span>
                      <Tip label={a.status === "added" ? "Remove this asset" : a.status === "renamed" ? "Undo the rename" : "Restore the baseline asset"}>
                        <button type="button" className="icon-btn icon-btn--sm" aria-label="Revert asset" onClick={() => {
                          um?.stopCapturing();
                          if (a.status === "added") removePath(doc, a.path);
                          else if (a.status === "renamed" && a.from) { removePath(doc, a.path); restoreAsset(doc, a.from, base.assets[a.from]!); }
                          else restoreAsset(doc, a.path, base.assets[a.path]!);
                          undoToast("Asset reverted");
                        }}>{a.status === "added" ? <ImageOff size={13} /> : <RotateCcw size={13} />}</button>
                      </Tip>
                    </div>
                  ))}
                </div>
              )}
            </nav>
            {current ? <FilePane key={current.path} change={current} base={base} live={live} session={session} onRevertFile={() => { um?.stopCapturing(); report([revertFile(current)], current.path); }} onRevertRange={(f, t) => revertRange(current.path, f, t)} />
              : <div className="vcmp__same"><p>Only assets changed.</p></div>}
          </div>
        )}
      </div>
    </Dialog>
  );
}

function FilePane({ change, base, live, session, onRevertFile, onRevertRange }: {
  change: FileChange; base: Version; live: Live; session: CollabSession; onRevertFile(): void; onRevertRange(from: number, to: number): void;
}) {
  const before = base.files[change.path] ?? "";
  const now = live.files[change.path] ?? "";
  // which hunks were (also) edited by people after the agent — those are kept by "Revert all"
  const touched = useMemo(() => {
    if (change.status !== "modified") return [];
    const check = humanCheck(session.doc, change.path);
    return hunks(before, now).map((h) => ({ h, by: [...new Set(h.fresh.flatMap(([s, e]) => check(h.fromB + s, h.fromB + e)))] })).filter((x) => x.by.length);
  }, [change, before, now, session]);
  const total = change.status === "modified" ? hunks(before, now).length : 1;
  const open = () => useWorkspace.getState().open(change.path, { pin: true });

  return (
    <div className="vdiff rv__pane">
      <div className="rv__file-bar">
        <span className="rv__file-name" title={change.path}>{change.path}</span>
        <span className="rv__file-note">
          {change.status === "added" ? "New file" : change.status === "removed" ? "Deleted by the session" : `${total} change${total === 1 ? "" : "s"}`}
          {touched.length > 0 && <> · <span className="rv__warn">{touched.length} edited by {[...new Set(touched.flatMap((t) => t.by))].join(", ")} since (kept)</span></>}
        </span>
        {change.status !== "removed" && <button type="button" className="btn btn--sm btn--ghost" onClick={open}>Open</button>}
        <button type="button" className="btn btn--sm" onClick={onRevertFile}>
          <RotateCcw size={13} /> {change.status === "removed" ? "Restore file" : change.status === "added" ? "Delete file" : "Revert file"}
        </button>
      </div>
      {touched.length > 0 && (
        <ul className="rv__touched">
          {touched.map(({ h, by }) => (
            <li key={h.fromB}><span className="tnum">Line {lineOf(now, h.fromB)}</span> · changed since by {by.join(", ")}</li>
          ))}
        </ul>
      )}
      <div className="vdiff__heads"><span>Before the agent</span><span>Now</span></div>
      {change.status === "removed"
        ? <div className="rv__gone"><Bot size={16} /> This file was deleted. “Restore file” brings back the version from the snapshot.</div>
        : <ReviewDiff path={change.path} base={before} live={now} onRevert={onRevertRange} />}
    </div>
  );
}
