import { useMemo } from "react";
import { FilePlus2, FileSearch, Command as CommandIcon } from "lucide-react";
import type { CollabSession } from "~/features/collab/session";
import { useConnection, useMainFile, useProjectEntries, useYText } from "~/features/collab/hooks";
import { useWorkspace } from "~/features/workspace/store";
import { ErrorBoundary } from "~/app/ErrorBoundary";
import { CodeEditor } from "./CodeEditor";
import { EditorTabs } from "./EditorTabs";
import { AssetViewer, Placeholder } from "./FileViewers";
import { FormatToolbar } from "./FormatToolbar";
import { useCan } from "~/features/auth/access";
import { Breadcrumbs } from "./Breadcrumbs";
import { StickyHeadings } from "./StickyHeadings";
import { useUi } from "~/lib/uiStore";
import { fileKind } from "~/features/notes/kind";
import { MarkdownToolbar } from "~/features/notes/MarkdownToolbar";

export function EditorPane({ session, projectId }: { session: CollabSession; projectId: string }) {
  const active = useWorkspace((s) => s.active);
  const { canEdit } = useCan();
  const mainFile = useMainFile(session);
  const entries = useProjectEntries(session);
  const { synced } = useConnection(session);
  const ytext = useYText(session, active);
  const showToolbar = useUi((s) => s.toolbar);
  const kind = active ? fileKind(active) : null;
  const entry = useMemo(() => entries.find((e) => e.path === active), [entries, active]);

  let body: React.ReactNode;
  if (!active) body = <EmptyEditor />;
  else if (ytext) body = <ErrorBoundary scope="The editor" key={active}><CodeEditor key={active} session={session} path={active} ytext={ytext} projectId={projectId} /></ErrorBoundary>;
  else if (entry?.type === "asset") body = <AssetViewer projectId={projectId} entry={entry} />;
  else if (!synced) body = <EditorSkeleton />;
  else body = (
    <Placeholder title="This file is gone" detail={`${active} was deleted or renamed. Someone else may have changed the project.`} />
  );

  return (
    <section className="editor" aria-label="Editor">
      <EditorTabs mainFile={mainFile} />
      {showToolbar && ytext && canEdit && kind === "typst" && <FormatToolbar />}
      {showToolbar && ytext && canEdit && kind === "markdown" && <MarkdownToolbar />}
      {ytext && <Breadcrumbs />}
      <div className="editor__body">{body}{ytext && <StickyHeadings />}</div>
    </section>
  );
}

function EditorSkeleton() {
  return (
    <div className="editor__skel" aria-busy="true" aria-label="Loading document">
      {[72, 40, 88, 64, 30, 78, 52, 84, 46].map((w, i) => <div key={i} className="skeleton" style={{ width: `${w}%`, opacity: 1 - i * 0.08 }} />)}
    </div>
  );
}

function EmptyEditor() {
  const setQuick = useWorkspace((s) => s.setQuickOpen);
  return (
    <div className="empty-editor">
      <p className="empty-editor__quote">Pick a file to start writing.</p>
      <div className="empty-editor__actions">
        <button type="button" className="empty-editor__action" onClick={() => setQuick("files")}><FileSearch size={16} /> Go to file</button>
        <button type="button" className="empty-editor__action" onClick={() => setQuick("commands")}><CommandIcon size={16} /> Command palette</button>
        <button type="button" className="empty-editor__action" onClick={() => document.querySelector<HTMLElement>('[aria-label="New file"]')?.click()}><FilePlus2 size={16} /> New file</button>
      </div>
    </div>
  );
}
