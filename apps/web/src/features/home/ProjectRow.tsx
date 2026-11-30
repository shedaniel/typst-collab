import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRightLeft, Copy, Crown, Download, HardDrive, MoreHorizontal, Pencil, Share2, Trash2 } from "lucide-react";
import type { ProjectSummary } from "@typst-collab/shared";
import { Avatar } from "~/ui/Avatar";
import { HoverCard } from "~/ui/HoverCard";
import { formatIp } from "~/lib/ip";
import { Menu, useMenu } from "~/ui/Menu";
import { confirmDialog } from "~/ui/confirm";
import { api, errorMessage, exportUrl } from "~/lib/api";
import { absoluteTime, relativeTime } from "~/lib/time";
import { downloadUrl } from "~/lib/download";
import { toast } from "~/lib/toasts";
import { useAuth } from "~/lib/auth";
import { ProjectRoleChip } from "~/features/auth/RoleChip";
import type { HomeProject } from "~/features/auth/projectAuth";
import { ShareDialog } from "~/features/auth/ShareDialog";
import { StorageDialog } from "~/features/auth/StorageDialog";
import { authApi } from "~/features/auth/authApi";

interface Props {
  project: ProjectSummary;
  onChange(p: ProjectSummary): void;
  onDeleted(id: string): void;
  /** Administrators: tick boxes for bulk transfer. */
  selectable?: boolean;
  selected?: boolean;
  onSelect?(id: string, shift: boolean): void;
  /** Open the transfer dialog for this project (`toMe`: the one-click "take ownership"). */
  onTransfer?(p: ProjectSummary, toMe: boolean): void;
}

export function ProjectRow({ project, onChange, onDeleted, selectable, selected, onSelect, onTransfer }: Props) {
  const accounts = useAuth((s) => s.mode === "accounts");
  const info = project as HomeProject;
  const owns = !accounts || info.role === "owner"; // deleting, transferring and storage belong to the owner (or a site administrator)
  const manage = owns || info.role === "manager"; // renaming and sharing also to a project admin
  const meId = useAuth((s) => s.me?.user.id);
  const notMine = accounts && !!info.viaAdmin && info.ownerId !== meId; // an administrator's view of somebody else's project
  const menu = useMenu();
  const [renaming, setRenaming] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [storage, setStorage] = useState(false);
  const [draft, setDraft] = useState(project.name);
  const inputRef = useRef<HTMLInputElement>(null);
  const cancelled = useRef(false);

  useEffect(() => { if (renaming) { inputRef.current?.focus(); inputRef.current?.select(); } }, [renaming]);

  const commit = async () => {
    setRenaming(false);
    if (cancelled.current) { cancelled.current = false; return; } // Escape: the blur that follows must not save
    const name = draft.trim();
    if (!name || name === project.name) { setDraft(project.name); return; }
    try {
      onChange(await api.updateProject(project.id, { name }));
    } catch (e) {
      setDraft(project.name);
      toast.error("Couldn’t rename the project", errorMessage(e));
    }
  };

  const duplicate = async () => {
    try { const p = await authApi.clone(project.id); toast.success(`Copied as “${p.name}”`); location.assign(`/p/${p.id}`); }
    catch (e) { toast.error("Couldn’t copy the project", errorMessage(e)); }
  };

  const remove = async () => {
    const ok = await confirmDialog({
      title: `Delete “${project.name}”?`,
      message: "Every file, asset and version in this project is removed for everyone. This cannot be undone.",
      confirmLabel: "Delete project", danger: true,
    });
    if (!ok) return;
    try { await api.deleteProject(project.id); onDeleted(project.id); toast.success(`Deleted “${project.name}”`); }
    catch (e) { toast.error("Couldn’t delete the project", errorMessage(e)); }
  };

  return (
    <li className={`prow${selected ? " is-selected" : ""}`}>
      <div className="prow__main">
        {selectable && (
          <input type="checkbox" className="prow__sel" checked={!!selected} aria-label={`Select ${project.name}`}
            onChange={() => { /* handled in onClick, which knows about Shift */ }}
            onClick={(e) => onSelect?.(project.id, e.shiftKey)} />
        )}
        {renaming ? (
          <input
            ref={inputRef} className="prow__rename" value={draft} aria-label="Project name" maxLength={80}
            onChange={(e) => setDraft(e.target.value)} onBlur={() => void commit()}
            onKeyDown={(e) => { if (e.nativeEvent.isComposing) return; if (e.key === "Enter") void commit(); if (e.key === "Escape") { cancelled.current = true; setDraft(project.name); setRenaming(false); } }}
          />
        ) : (
          <HoverCard placement="bottom-start" content={<ProjectCard project={project} />}>
            <Link to={`/p/${project.id}`} className="prow__name">{project.name}</Link>
          </HoverCard>
        )}
        {accounts && info.role && (
          <span className="prow__chips">
            <ProjectRoleChip role={info.role} viaAdmin={info.viaAdmin} />
            {info.ownerName && info.role !== "owner" || info.viaAdmin ? <span className="prow__owner" title="Owner">by {info.ownerName ?? "nobody"}</span> : null}
            {notMine && onTransfer && <button type="button" className="btn btn--sm prow__take" onClick={() => onTransfer(project, true)}><Crown size={12} />Take ownership</button>}
          </span>
        )}
        <span className="prow__leader" aria-hidden="true" />
      </div>
      <div className="prow__meta">
        <span className="prow__files tnum">{project.fileCount} {project.fileCount === 1 ? "file" : "files"}</span>
        <span className="prow__editor">
          {project.lastEditor ? <><Avatar identity={project.lastEditor} size={18} /> <span>{project.lastEditor.name}</span></> : <span className="prow__nobody">no edits yet</span>}
        </span>
        <time className="prow__time tnum" dateTime={new Date(project.updatedAt).toISOString()} title={absoluteTime(project.updatedAt)}>{relativeTime(project.updatedAt)}</time>
        <button ref={menu.ref} type="button" className="icon-btn prow__more" aria-label={`Actions for ${project.name}`} aria-haspopup="menu" aria-expanded={menu.open} onClick={menu.toggle}>
          <MoreHorizontal size={16} />
        </button>
      </div>
      <Menu
        open={menu.open} onClose={menu.close} anchor={menu.ref} placement="bottom-end"
        items={[
          ...(manage ? [{ id: "rename", label: "Rename", icon: <Pencil size={14} />, onSelect: () => { cancelled.current = false; setDraft(project.name); setRenaming(true); } }] : []),
          ...(accounts && manage ? [{ id: "share", label: "Share…", icon: <Share2 size={14} />, onSelect: () => setSharing(true) }] : []),
          ...(notMine && onTransfer ? [{ id: "take", label: "Take ownership", icon: <Crown size={14} />, onSelect: () => onTransfer(project, true) }] : []),
          ...(accounts && owns && onTransfer ? [{ id: "transfer", label: "Transfer…", icon: <ArrowRightLeft size={14} />, onSelect: () => onTransfer(project, false) }] : []),
          ...(accounts && owns ? [{ id: "storage", label: "Storage…", icon: <HardDrive size={14} />, onSelect: () => setStorage(true) }] : []),
          ...(accounts && manage ? [{ id: "copy", label: "Make a copy", icon: <Copy size={14} />, onSelect: () => void duplicate() }] : []),
          { id: "zip", label: "Download ZIP", icon: <Download size={14} />, onSelect: () => downloadUrl(exportUrl(project.id, "zip")) },
          ...(owns ? [{ separator: true as const }, { id: "delete", label: "Delete…", icon: <Trash2 size={14} />, danger: true, onSelect: () => void remove() }] : []),
        ]}
      />
      {accounts && owns && <StorageDialog open={storage} onClose={() => setStorage(false)} projectId={project.id} projectName={project.name} />}
      {accounts && manage && <ShareDialog open={sharing} onClose={() => setSharing(false)} projectId={project.id} projectName={project.name} />}
    </li>
  );
}

function ProjectCard({ project }: { project: ProjectSummary }) {
  const ed = project.lastEditor;
  return (
    <div className="hcard__body">
      <div className="hcard__title">{project.name}</div>
      <dl className="hcard__meta">
        <dt>Created</dt><dd>{absoluteTime(project.createdAt)}</dd>
        <dt>Edited</dt><dd>{absoluteTime(project.updatedAt)}</dd>
        <dt>Files</dt><dd className="tnum">{project.fileCount}</dd>
        <dt>Main file</dt><dd>{project.mainFile}</dd>
        {ed && <><dt>Last editor</dt><dd className="hcard__viewer"><Avatar identity={ed} size={16} />{ed.name}{ed.ip ? <span className="hcard__sub"> · {formatIp(ed.ip).text}</span> : null}</dd></>}
      </dl>
    </div>
  );
}
