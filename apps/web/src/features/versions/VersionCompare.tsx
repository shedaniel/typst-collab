import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, RotateCcw } from "lucide-react";
import { diffLines } from "diff";
import { MergeView } from "@codemirror/merge";
import { EditorState } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";
import { getAssets, getFiles, type Version, type VersionSummary } from "@typst-collab/shared";
import { api } from "~/lib/api";
import { useAsync } from "~/lib/useAsync";
import { absoluteTime } from "~/lib/time";
import { FileIcon } from "~/features/files/fileIcons";
import { editorTheme } from "~/features/editor/extensions/theme";
import { typstLanguage } from "~/features/editor/extensions/language";
import { fileKind } from "~/features/notes/kind";
import { staticLanguage } from "~/features/notes/language";
import type { CollabSession } from "~/features/collab/session";
import { Tip } from "~/ui/Tooltip";
import { PagesView } from "./pagediff/PagesView";

interface FileChange { path: string; status: "added" | "removed" | "modified"; added: number; removed: number; before: string; after: string }

function currentText(session: CollabSession): Record<string, string> {
  const out: Record<string, string> = {};
  getFiles(session.doc).forEach((t, p) => (out[p] = t.toString()));
  return out;
}

function countDiff(a: string, b: string) {
  let added = 0, removed = 0;
  for (const part of diffLines(a, b)) { if (part.added) added += part.count ?? 0; if (part.removed) removed += part.count ?? 0; }
  return { added, removed };
}

function computeChanges(version: Version, now: Record<string, string>): FileChange[] {
  const paths = new Set([...Object.keys(version.files), ...Object.keys(now)]);
  const out: FileChange[] = [];
  for (const path of paths) {
    const before = version.files[path], after = now[path];
    if (before === after) continue;
    if (before === undefined) out.push({ path, status: "added", added: after!.split("\n").length, removed: 0, before: "", after: after! });
    else if (after === undefined) out.push({ path, status: "removed", added: 0, removed: before.split("\n").length, before, after: "" });
    else out.push({ path, status: "modified", ...countDiff(before, after), before, after });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

interface Props { session: CollabSession; projectId: string; version: VersionSummary; onBack(): void; onRestore(): void; canRestore?: boolean }

/** Left = the saved version, right = the project as it is now. Collapsed unchanged regions keep it readable. */
export default function VersionCompare({ session, projectId, version, onBack, onRestore, canRestore = true }: Props) {
  const full = useAsync(() => api.version(projectId, version.id), [projectId, version.id]);
  const [picked, setPicked] = useState<string | null>(null);
  const [view, setView] = useState<"text" | "pages">("text");

  const changes = useMemo(() => (full.data ? computeChanges(full.data, currentText(session)) : []), [full.data, session]);
  const assetDiff = useMemo(() => {
    if (!full.data) return { added: 0, removed: 0, changed: 0 };
    const now = Object.fromEntries(getAssets(session.doc).entries());
    const keys = new Set([...Object.keys(full.data.assets), ...Object.keys(now)]);
    let added = 0, removed = 0, changed = 0;
    for (const k of keys) { const a = full.data.assets[k], b = now[k]; if (!a) added++; else if (!b) removed++; else if (a.hash !== b.hash) changed++; }
    return { added, removed, changed };
  }, [full.data, session]);

  const current = changes.find((c) => c.path === picked) ?? changes[0];

  return (
    <div className="vcmp">
      <div className="vcmp__bar">
        <button type="button" className="btn btn--sm btn--ghost" onClick={onBack}><ArrowLeft size={14} /> History</button>
        <div className="vcmp__title">
          <strong>{version.label ?? "Snapshot"}</strong>
          <span className="vcmp__when">{absoluteTime(version.createdAt)}</span>
        </div>
        <div className="segmented vcmp__modes" role="group" aria-label="Compare">
          <Tip label="Text" desc="Line-by-line changes of the source files"><button type="button" aria-pressed={view === "text"} onClick={() => setView("text")}>Text</button></Tip>
          <Tip label="Pages" desc="Compile both and compare the rendered pages"><button type="button" aria-pressed={view === "pages"} onClick={() => setView("pages")}>Pages</button></Tip>
        </div>
        {canRestore && <button type="button" className="btn btn--sm btn--primary" onClick={onRestore}><RotateCcw size={14} /> Restore this version</button>}
      </div>

      {full.loading && <div className="vlist__loading"><span className="spinner" /> Comparing</div>}
      {full.error && <p className="field__error" role="alert">Couldn’t load this version: {full.error.message}</p>}

      {full.data && view === "pages" && <PagesView session={session} projectId={projectId} version={version} full={full.data} />}

      {full.data && view === "text" && changes.length === 0 && (
        <div className="vcmp__same">
          <p className="vcmp__same-title">Identical to the current text</p>
          <p>No text file differs from this snapshot.{assetDiff.added + assetDiff.removed + assetDiff.changed > 0 ? ` ${assetDiff.added + assetDiff.removed + assetDiff.changed} asset${assetDiff.added + assetDiff.removed + assetDiff.changed === 1 ? "" : "s"} differ.` : ""}</p>
        </div>
      )}

      {full.data && view === "text" && changes.length > 0 && (
        <div className="vcmp__grid">
          <nav className="vcmp__files" aria-label="Changed files">
            {changes.map((c) => (
              <button key={c.path} type="button" className={`vfile${current?.path === c.path ? " is-active" : ""}`} onClick={() => setPicked(c.path)}>
                <FileIcon path={c.path} />
                <span className="vfile__name" title={c.path}>{c.path}</span>
                <span className="vfile__stat tnum"><span className="vfile__add">+{c.added}</span> <span className="vfile__del">−{c.removed}</span></span>
              </button>
            ))}
            {(assetDiff.added + assetDiff.removed + assetDiff.changed) > 0 && (
              <p className="vcmp__assets tnum">Assets: +{assetDiff.added} −{assetDiff.removed} ~{assetDiff.changed}</p>
            )}
          </nav>
          {current && <DiffPane key={current.path} change={current} leftLabel={`Saved ${absoluteTime(version.createdAt)}`} />}
        </div>
      )}
    </div>
  );
}

function DiffPane({ change, leftLabel }: { change: FileChange; leftLabel: string }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const ext = [lineNumbers(), editorTheme, fileKind(change.path) === "typst" ? typstLanguage : staticLanguage(change.path), EditorView.lineWrapping, EditorState.readOnly.of(true), EditorView.editable.of(false)];
    const mv = new MergeView({
      a: { doc: change.before, extensions: ext },
      b: { doc: change.after, extensions: ext },
      parent: host.current!,
      highlightChanges: true,
      gutter: true,
      collapseUnchanged: { margin: 3, minSize: 5 },
    });
    return () => mv.destroy();
  }, [change]);
  return (
    <div className="vdiff">
      <div className="vdiff__heads"><span>{leftLabel}</span><span>Current{change.status === "removed" ? " (deleted)" : change.status === "added" ? " (new file)" : ""}</span></div>
      <div ref={host} className="vdiff__host" />
    </div>
  );
}
