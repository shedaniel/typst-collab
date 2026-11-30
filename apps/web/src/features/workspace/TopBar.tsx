import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { History, Bot, PanelLeft, Eye, Pencil, Share2, Copy } from "lucide-react";
import type { ProjectSummary } from "@typst-collab/shared";
import { getMeta } from "@typst-collab/shared";
import { LogoMark } from "~/app/Logo";
import { ThemeMenu } from "~/app/ThemeMenu";
import { IdentityMenu } from "~/app/IdentityMenu";
import { Tip } from "~/ui/Tooltip";
import { api, errorMessage } from "~/lib/api";
import { toast } from "~/lib/toasts";
import { useAuth } from "~/lib/auth";
import { ShareDialog } from "~/features/auth/ShareDialog";
import { authApi } from "~/features/auth/authApi";
import { GuestBadge } from "~/features/auth/GuestMenu";
import type { CollabSession } from "~/features/collab/session";
import { useCollaborators } from "~/features/collab/hooks";
import { PresenceStack } from "~/features/presence/PresenceStack";
import { useWorkspace } from "./store";
import { ConnectionPill } from "./ConnectionPill";
import { ProjectAdminChip, ReadOnlyChip } from "~/features/auth/WorkspaceAccess";
import { noteReadOnly, useAccess, useCan } from "~/features/auth/access";
import { ExportMenu } from "~/features/export/ExportMenu";
import { SettingsPopover } from "./SettingsPopover";
import { ActivityButton } from "~/features/activity/ActivityButton";
import { ReviewChip } from "~/features/review/ReviewChip";

interface Props {
  project: ProjectSummary;
  session: CollabSession;
  narrow: boolean;
  pane: "editor" | "preview";
  onPane(p: "editor" | "preview"): void;
  onProjectRenamed(name: string): void;
  sidebarOpen: boolean;
  onSidebar(): void;
}

export function TopBar({ project, session, narrow, pane, onPane, onProjectRenamed, sidebarOpen, onSidebar }: Props) {
  const people = useCollaborators(session);
  const { setVersionsOpen, setConnectOpen, shareOpen, setShareOpen } = useWorkspace();
  const accounts = useAuth((s) => s.mode === "accounts");
  const guest = useAuth((s) => s.guest);
  const { canManage } = useCan();
  const canClone = useAccess((a) => a.canClone);
  const navigate = useNavigate();
  const [copying, setCopying] = useState(false);
  const copyProject = async () => {
    setCopying(true);
    try { const p = await authApi.clone(project.id); toast.success(`Copied to your account as “${p.name}”`, p.skipped?.length ? `${p.skipped.length} missing asset${p.skipped.length === 1 ? "" : "s"} were skipped.` : undefined); navigate(`/p/${p.id}`); }
    catch (e) { toast.error("Couldn’t copy the project", errorMessage(e)); }
    finally { setCopying(false); }
  };
  const guestExport = useAuth((s) => s.config?.guestExport);
  const exportAllowed = !guest || guestExport !== false;

  return (
    <header className="topbar">
      <div className="topbar__left">
        <Tip label="Toggle sidebar" shortcut="Mod-\" side="bottom">
          <button type="button" className={`icon-btn${sidebarOpen ? " is-on" : ""}`} aria-label="Toggle sidebar" aria-pressed={sidebarOpen} onClick={onSidebar}>
            <PanelLeft size={17} />
          </button>
        </Tip>
        {guest ? <span className="topbar__logo" aria-hidden="true"><LogoMark size={24} /></span> : <Tip label="All projects"><Link to="/" className="topbar__logo" aria-label="All projects"><LogoMark size={24} /></Link></Tip>}
        <ProjectName session={session} project={project} onRenamed={onProjectRenamed} />
      </div>

      {narrow && (
        <div className="segmented topbar__panes" role="group" aria-label="Pane">
          <button type="button" aria-pressed={pane === "editor"} onClick={() => onPane("editor")}><Pencil size={13} /> Edit</button>
          <button type="button" aria-pressed={pane === "preview"} onClick={() => onPane("preview")}><Eye size={13} /> Preview</button>
        </div>
      )}

      <div className="topbar__right">
        <ReviewChip session={session} />
        <PresenceStack people={people} />
        <ProjectAdminChip />
        <ReadOnlyChip />
        <GuestBadge />
        <ConnectionPill session={session} />
        <span className="topbar__sep" />
        <Tip label="Version history"><button type="button" className="btn btn--ghost btn--sm" aria-label="Versions: version history" onClick={() => setVersionsOpen(true)}><History size={15} /><span className="topbar__btn-label">Versions</span></button></Tip>
        <ActivityButton />
        {!guest && <Tip label="Connect an AI agent over MCP"><button type="button" className="btn btn--ghost btn--sm" aria-label="Agents: connect an AI agent" onClick={() => setConnectOpen(true)}><Bot size={15} /><span className="topbar__btn-label">Agents</span></button></Tip>}
        {accounts && canClone && !canManage && !guest && <Tip label="Copy to my account" desc="Files and assets, without the history"><button type="button" className="btn btn--ghost btn--sm" aria-label="Copy to my account" disabled={copying} onClick={() => void copyProject()}><Copy size={15} /><span className="topbar__btn-label">{copying ? "Copying…" : "Copy"}</span></button></Tip>}
        {accounts && canManage && !guest && <Tip label="Share this project" desc="People and links"><button type="button" className="btn btn--sm" aria-label="Share" onClick={() => setShareOpen(true)}><Share2 size={14} /><span className="topbar__btn-label">Share</span></button></Tip>}
        {exportAllowed && <ExportMenu projectId={project.id} projectName={project.name} />}
        <SettingsPopover />
        <ThemeMenu />
        <IdentityMenu takenNames={people.filter((p) => !p.isSelf).map((p) => p.user.name)} />
      </div>
      {accounts && canManage && !guest && <ShareDialog open={shareOpen} onClose={() => setShareOpen(false)} projectId={project.id} projectName={project.name} />}
    </header>
  );
}

function ProjectName({ session, project, onRenamed }: { session: CollabSession; project: ProjectSummary; onRenamed(n: string): void }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(project.name);
  const [draft, setDraft] = useState(project.name);
  const inputRef = useRef<HTMLInputElement>(null);
  const cancelled = useRef(false);

  // pick up renames made by collaborators (the server mirrors the name into the doc)
  useEffect(() => {
    const meta = getMeta(session.doc);
    const read = () => { const n = meta.get("name"); if (typeof n === "string" && n) setName(n); };
    read();
    meta.observe(read);
    return () => meta.unobserve(read);
  }, [session]);
  useEffect(() => { document.title = `${name} · Typst Collab`; }, [name]);
  useEffect(() => { if (editing) { inputRef.current?.focus(); inputRef.current?.select(); } }, [editing]);

  const commit = async () => {
    setEditing(false);
    if (cancelled.current) { cancelled.current = false; return; } // Escape: the blur that follows must not save
    const next = draft.trim();
    if (!next || next === name) return;
    const prev = name;
    setName(next);
    try { await api.updateProject(project.id, { name: next }); onRenamed(next); }
    catch (e) { setName(prev); toast.error("Couldn’t rename the project", errorMessage(e)); }
  };

  if (editing) {
    return (
      <input
        ref={inputRef} className="topbar__name-input" value={draft} maxLength={80} aria-label="Project name"
        onChange={(e) => setDraft(e.target.value)} onBlur={() => void commit()}
        onKeyDown={(e) => { if (e.nativeEvent.isComposing) return; if (e.key === "Enter") void commit(); if (e.key === "Escape") { cancelled.current = true; setEditing(false); } }}
      />
    );
  }
  return (
    <Tip label="Rename project">
      <button type="button" className="topbar__name" onClick={() => { if (!useAccess.getState().canManage) { noteReadOnly("rename the project"); return; } cancelled.current = false; setDraft(name); setEditing(true); }}>{name}</button>
    </Tip>
  );
}
