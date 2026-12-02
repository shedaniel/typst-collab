import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import type { ProjectSummary } from "@typst-collab/shared";
import { CollabSession } from "~/features/collab/session";
import { SessionContext, useConnection, useMainFile, useProjectEntries } from "~/features/collab/hooks";
import { currentSession } from "~/features/collab/current";
import { usePresenceSync } from "~/features/presence/usePresenceSync";
import { useFollow } from "~/features/presence/useFollow";
import { FollowBanner } from "~/features/presence/FollowBanner";
import { useCollaborators } from "~/features/collab/hooks";
import { LspConnection } from "~/features/editor/lsp/connection";
import { useProblems } from "~/features/problems/store";
import { watchSession } from "~/features/version/watch";
import { DowngradeBanner, useWorkspaceAccess } from "~/features/auth/WorkspaceAccess";
import { useAccess } from "~/features/auth/access";
import { AccessEnded } from "~/features/auth/AccessScreens";
import { useAuth } from "~/lib/auth";
import { AdminViewBanner } from "~/features/auth/AdminViewBanner";
import { StorageBanner, useProjectStorage } from "~/features/auth/StorageBanner";
import { watchTyping } from "~/features/auth/typedStash";
import { startSharesModel } from "~/features/wordcount/sharesModel";
import { startAuthorAliases } from "~/features/authorship/aliases";
import { refreshMissingFromServer, useMissingAssets } from "~/features/assets/missing";
import { startWordCountModel } from "~/features/wordcount/model";
import { startSpellDictionary } from "~/features/spell/dictionary";
import { ProblemsPanel, type PanelView } from "~/features/problems/ProblemsPanel";
import { QuickOpen } from "~/features/palette/QuickOpen";
import { VersionsDrawer } from "~/features/versions/VersionsDrawer";
import { ConnectDialog } from "~/features/mcp/ConnectDialog";
import { ErrorBoundary } from "~/app/ErrorBoundary";
import { BootScreen } from "~/app/BootScreen";
import { Resizer } from "~/ui/Resizer";
import { useIdentity } from "~/lib/identity";
import { useUi } from "~/lib/uiStore";
import { useMedia, usePhone } from "~/lib/useMedia";
import { useWorkspace } from "./store";
import { useWorkspaceShortcuts } from "./shortcuts";
import { TopBar } from "./TopBar";
import { Sidebar } from "./Sidebar";
import { StatusBar } from "./StatusBar";
import { MobileTabs, useMobileViews } from "./MobileTabs";
import { ConnectionBanner } from "./ConnectionPill";
import { RenameDialog } from "./RenameDialog";
import { QuickFixMenu } from "./QuickFixMenu";
import { EditorContextMenu } from "~/features/editor/EditorContextMenu";
import { PeekDefinition } from "~/features/editor/PeekDefinition";
import { ShortcutsDialog } from "~/features/help/ShortcutsDialog";
import { KeybindingsDialog } from "~/features/help/KeybindingsDialog";
import { ToolDialogs } from "~/features/editor/toolbar/ToolDialogs";
import { MathPalette } from "~/features/math/MathPalette";
import { CollabLayer } from "~/features/comments/CollabLayer";
import { useLsp } from "~/features/editor/lsp/store";
import { isMarkdownPath } from "~/features/notes/kind";
import "./workspace.css";
import "~/features/files/files.css";
import "~/features/editor/editor.css";

const EditorPane = lazy(() => import("~/features/editor/EditorPane").then((m) => ({ default: m.EditorPane })));
const PreviewPane = lazy(() => import("~/features/preview/PreviewPane").then((m) => ({ default: m.PreviewPane })));
const NotesPreview = lazy(() => import("~/features/notes/NotesPreview").then((m) => ({ default: m.NotesPreview })));

export function Workspace({ project: initial }: { project: ProjectSummary }) {
  const [project, setProject] = useState(initial);
  const [session, setSession] = useState<CollabSession | null>(null);
  const identityReady = useIdentity((s) => s.ready);

  useEffect(() => {
    if (!identityReady) return;
    const s = new CollabSession(initial.id, useIdentity.getState().identity);
    currentSession.set(s);
    useWorkspace.getState().enter(initial.id);
    useProblems.getState().enter(initial.id);
    useMissingAssets.getState().enter(initial.id);
    refreshMissingFromServer(initial.id);
    setSession(s);
    const lsp = new LspConnection(initial.id);
    lsp.start();
    return () => {
      lsp.stop();
      s.destroy();
      currentSession.set(null);
      useLsp.getState().set({ outline: [], references: null, quickFixes: null });
      useProblems.getState().enter(null);
      useMissingAssets.getState().enter(null);
      setSession(null);
    };
  }, [initial.id, identityReady]);

  if (!session) return <BootScreen label="Connecting to the project" />;
  return (
    <SessionContext.Provider value={session}>
      <Shell project={project} session={session} onRenamed={(name) => setProject((p) => ({ ...p, name }))} />
    </SessionContext.Provider>
  );
}

function Shell({ project, session, onRenamed }: { project: ProjectSummary; session: CollabSession; onRenamed(n: string): void }) {
  const narrow = useMedia("(max-width: 900px)");
  const phone = usePhone();
  const mobile = useMobileViews();
  const [pane, setPaneState] = useState<"editor" | "preview">("editor");
  const setPane = (p: "editor" | "preview") => { setPaneState(p); if (phone) mobile.go(p); };
  const paneNow: "editor" | "preview" = phone ? (mobile.view === "preview" ? "preview" : "editor") : pane;
  const [drawer, setDrawer] = useState(false); // narrow screens: the sidebar is a drawer, closed until asked for
  const [panelView, setPanelView] = useState<PanelView>("problems");
  const ui = useUi();
  const { active, quickOpen, versionsOpen, connectOpen, setVersionsOpen, setConnectOpen } = useWorkspace();
  const mainFile = useMainFile(session);
  const entries = useProjectEntries(session);
  const { synced } = useConnection(session);
  const [params, setParams] = useSearchParams();
  const centerRef = useRef<HTMLDivElement>(null);
  const dragStart = useRef({ share: 0.5, width: 1 });
  const sidebarRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  // While a splitter is dragged the new size goes straight to the DOM, once per frame. The persisted store (which the whole shell
  // subscribes to, and which would re-render it and rewrite localStorage on every pointer move) is updated once, on release.
  const live = useRef({ raf: 0, apply: null as null | (() => void), commit: null as null | (() => void) });
  const dragTo = (apply: () => void, commit: () => void) => {
    const l = live.current;
    l.apply = apply; l.commit = commit;
    if (!l.raf) l.raf = requestAnimationFrame(() => { l.raf = 0; l.apply?.(); });
  };
  const dragEnd = () => {
    const l = live.current;
    cancelAnimationFrame(l.raf); l.raf = 0;
    l.apply?.(); l.commit?.();
    l.apply = null; l.commit = null;
  };
  const lspRefs = useLsp((s) => s.references);

  usePresenceSync(session);
  useWorkspaceAccess(session);
  useProjectStorage(project.id);
  const lost = useAccess((s) => s.lost);
  const endedGuest = useAuth((s) => s.ended);
  useEffect(() => { if (narrow) setDrawer(false); }, [active, narrow]); // opening a file closes the drawer
  useEffect(() => { if (phone && active) mobile.go("editor"); }, [active, phone]); // eslint-disable-line react-hooks/exhaustive-deps -- opening a file in the full-screen list returns to the editor
  useEffect(() => startWordCountModel(session), [session]);
  useEffect(() => watchTyping(session.doc), [session]);
  useEffect(() => startSharesModel(session), [session]);
  useEffect(() => startAuthorAliases(project.id), [project.id]);
  // Everything autosaves through Yjs, so the only thing worth a warning is edits that never reached the server.
  useEffect(() => {
    let unsynced = false;
    const onUpdate = (_u: Uint8Array, origin: unknown) => { if (origin !== session.provider && session.connection !== "connected") unsynced = true; };
    const onSync = (synced: boolean) => { if (synced) unsynced = false; };
    const onUnload = (e: BeforeUnloadEvent) => { if ((unsynced && session.connection !== "connected")) { e.preventDefault(); e.returnValue = ""; } };
    session.doc.on("update", onUpdate);
    session.provider.on("sync", onSync);
    window.addEventListener("beforeunload", onUnload);
    return () => { session.doc.off("update", onUpdate); session.provider.off("sync", onSync); window.removeEventListener("beforeunload", onUnload); };
  }, [session]);
  useEffect(() => startSpellDictionary(session), [session]);
  useEffect(() => watchSession(session), [session]); // a reconnect after a drop re-checks the deployed version
  useFollow(session);
  const people = useCollaborators(session);
  useWorkspaceShortcuts();

  // first open: ?file= wins, then restored tabs, then the main file
  const bootstrapped = useRef(false);
  useEffect(() => {
    if (!synced || bootstrapped.current) return;
    bootstrapped.current = true;
    const ws = useWorkspace.getState();
    const wanted = params.get("file");
    const paths = new Set(entries.map((e) => e.path));
    if (wanted && paths.has(wanted)) ws.open(wanted);
    else if (!ws.active || !paths.has(ws.active)) {
      ws.reconcile(paths);
      if (!useWorkspace.getState().active) { const first = paths.has(mainFile) ? mainFile : [...paths].find((p) => p.endsWith(".typ")); if (first) ws.open(first); }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [synced]);

  // diagnostics only ever point at files that exist in this project
  useEffect(() => {
    useProblems.getState().setExisting(synced ? new Set(entries.map((e) => e.path)) : null);
  }, [entries, synced]);

  // tabs follow remote deletes/renames once we have real data
  useEffect(() => {
    if (!synced || !bootstrapped.current) return;
    useWorkspace.getState().reconcile(new Set(entries.map((e) => e.path)));
  }, [entries, synced]);

  // active file mirrors into the URL
  useEffect(() => {
    if (!bootstrapped.current) return;
    const cur = params.get("file");
    if ((active ?? null) === cur) return;
    const next = new URLSearchParams(params);
    if (active) next.set("file", active); else next.delete("file");
    setParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, synced]);

  useEffect(() => { if (lspRefs) { setPanelView("references"); ui.set("panelOpen", true); } }, [lspRefs]); // eslint-disable-line react-hooks/exhaustive-deps

  const onPreviewResize = (delta: number) => {
    const share = Math.max(0.2, Math.min(0.75, dragStart.current.share - delta / dragStart.current.width));
    dragTo(() => { if (previewRef.current) previewRef.current.style.flexBasis = `${share * 100}%`; }, () => ui.set("previewShare", share));
  };

  // a Markdown note on screen: its rendered text takes the preview pane; the Typst preview stays mounted underneath (engine, scroll and zoom intact)
  const notesPreview = !!active && isMarkdownPath(active);
  const showSidebar = phone ? false : narrow ? drawer : ui.sidebarOpen;
  if (lost || endedGuest) return <AccessEnded code={lost ?? 4401} />;
  return (
    <div className={`ws${phone ? " ws--phone" : ""}`}>
      <TopBar project={project} session={session} narrow={narrow} pane={paneNow} onPane={setPane} onProjectRenamed={onRenamed} sidebarOpen={showSidebar} onSidebar={() => (narrow ? setDrawer((d) => !d) : ui.set("sidebarOpen", !ui.sidebarOpen))} />
      <div className="ws__body">
        {showSidebar && (
          <>
            {narrow && <button type="button" className="ws__scrim" aria-label="Close sidebar" onClick={() => setDrawer(false)} />}
            <div ref={sidebarRef} className={`ws__sidebar${narrow ? " is-overlay" : ""}`} style={narrow ? undefined : { ["--sb-w" as string]: `${ui.sidebarWidth}px` }}>
              <Sidebar project={project} session={session} />
            </div>
            {!narrow && (
              <Resizer
                orientation="vertical" label="Resize sidebar" value={ui.sidebarWidth} min={200} max={520}
                onStart={() => { dragStart.current.width = ui.sidebarWidth; }}
                onDrag={(d) => { const w = Math.max(200, Math.min(520, dragStart.current.width + d)); dragTo(() => sidebarRef.current?.style.setProperty("--sb-w", `${w}px`), () => ui.set("sidebarWidth", w)); }}
                onEnd={dragEnd}
                onNudge={(d) => ui.set("sidebarWidth", Math.max(200, Math.min(520, ui.sidebarWidth + d)))}
              />
            )}
          </>
        )}
        {phone && mobile.view === "files" && <div className="ws__files"><Sidebar project={project} session={session} /></div>}
        <div className={`ws__center${phone && mobile.view === "files" ? " is-hidden" : ""}`} ref={centerRef}>
          {(!narrow || paneNow === "editor") && (
            <div className="ws__editor">
              <ConnectionBanner session={session} />
              <DowngradeBanner />
              <AdminViewBanner projectId={project.id} projectName={project.name} onShare={() => useWorkspace.getState().setShareOpen(true)} />
              <StorageBanner projectId={project.id} projectName={project.name} />
              <FollowBanner people={people} />
              <div className="ws__editor-main">
                <ErrorBoundary scope="The editor">
                  <Suspense fallback={<div className="ws__loading"><span className="spinner" /></div>}>
                    <EditorPane session={session} projectId={project.id} />
                  </Suspense>
                </ErrorBoundary>
              </div>
              {ui.panelOpen && (
                <>
                  <Resizer
                    orientation="horizontal" label="Resize panel" value={ui.panelHeight} min={90} max={520}
                    onStart={() => { dragStart.current.width = ui.panelHeight; }}
                    onDrag={(d) => { const h = Math.max(90, Math.min(520, dragStart.current.width - d)); dragTo(() => { if (panelRef.current) panelRef.current.style.height = `${h}px`; }, () => ui.set("panelHeight", h)); }}
                    onEnd={dragEnd}
                    onNudge={(d) => ui.set("panelHeight", Math.max(90, Math.min(520, ui.panelHeight - d)))}
                  />
                  <div ref={panelRef} className="ws__panel" style={{ height: ui.panelHeight }}><ProblemsPanel view={panelView} onView={setPanelView} /></div>
                </>
              )}
            </div>
          )}
          {!narrow && (
            <Resizer
              orientation="vertical" label="Resize preview" value={ui.previewShare * 100} min={20} max={75} unit="%"
              onStart={() => { dragStart.current = { share: ui.previewShare, width: centerRef.current?.clientWidth ?? 1 }; }}
              onDrag={onPreviewResize}
              onEnd={dragEnd}
              onNudge={(d) => ui.set("previewShare", Math.max(0.2, Math.min(0.75, ui.previewShare - d / (centerRef.current?.clientWidth ?? 1))))}
            />
          )}
          {(!narrow || paneNow === "preview") && (
            <div ref={previewRef} className="ws__preview" style={narrow ? undefined : { flexBasis: `${ui.previewShare * 100}%` }}>
              <div className={`ws__pvslot${notesPreview ? " is-covered" : ""}`} inert={notesPreview}>
                <ErrorBoundary scope="The preview">
                  <Suspense fallback={<div className="ws__loading"><span className="spinner" /></div>}>
                    <PreviewPane session={session} projectId={project.id} />
                  </Suspense>
                </ErrorBoundary>
              </div>
              {notesPreview && (
                <div className="ws__pvslot ws__pvslot--notes">
                  <ErrorBoundary scope="The notes preview" key={project.id}>
                    <Suspense fallback={<div className="ws__loading"><span className="spinner" /></div>}>
                      <NotesPreview session={session} projectId={project.id} path={active} />
                    </Suspense>
                  </ErrorBoundary>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      {phone ? (
        <div className="ws__bottom">
          {mobile.view === "editor" && <StatusBar />}
          <MobileTabs view={mobile.view} onView={mobile.go} />
        </div>
      ) : <StatusBar />}
      <QuickOpen session={session} projectId={project.id} projectName={project.name} />
      <VersionsDrawer open={versionsOpen} onClose={() => setVersionsOpen(false)} projectId={project.id} session={session} />
      <ConnectDialog open={connectOpen} onClose={() => setConnectOpen(false)} projectId={project.id} projectName={project.name} />
      <RenameDialog />
      <QuickFixMenu />
      <EditorContextMenu />
      <PeekDefinition />
      <ShortcutsDialog />
      <KeybindingsDialog />
      <ToolDialogs />
      <MathPalette />
      <CollabLayer session={session} />
      <span hidden>{quickOpen}</span>
    </div>
  );
}
