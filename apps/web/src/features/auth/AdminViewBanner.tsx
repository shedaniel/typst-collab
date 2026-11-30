import { useEffect, useState } from "react";
import { Crown, ShieldCheck, Share2, X } from "lucide-react";
import { useAuth } from "~/lib/auth";
import { refreshAccess, useAccess } from "./access";
import { authApi } from "./authApi";
import { TransferDialog } from "./TransferDialog";

const KEY = (id: string) => `typst-collab:admin-view:${id}`;
const wasDismissed = (id: string) => { try { return sessionStorage.getItem(KEY(id)) === "1"; } catch { return false; } };

/**
 * An administrator who opens a project they do not own sees who does, and can take it over in one click. It is not a warning: the
 * administrator may well mean to be here. It is dismissible (for this tab) and goes away by itself once they own the project.
 */
export function AdminViewBanner({ projectId, projectName, onShare }: { projectId: string; projectName: string; onShare(): void }) {
  const accounts = useAuth((s) => s.mode === "accounts" && !s.guest);
  const viaAdmin = useAccess((a) => a.viaAdmin);
  const role = useAccess((a) => a.role);
  const [owner, setOwner] = useState<{ id: string; name: string } | null>(null);
  const [gone, setGone] = useState(() => wasDismissed(projectId));
  const [taking, setTaking] = useState(false);
  const show = accounts && viaAdmin && role === "owner";
  useEffect(() => { setGone(wasDismissed(projectId)); }, [projectId]);
  useEffect(() => {
    if (!show) return;
    let live = true;
    authApi.members(projectId).then((m) => { if (live) setOwner(m.owner ? { id: m.owner.id, name: m.owner.displayName } : null); }, () => { /* the banner works without a name */ });
    return () => { live = false; };
  }, [show, projectId]);
  if (!show || gone) return null;
  const dismiss = () => { try { sessionStorage.setItem(KEY(projectId), "1"); } catch { /* not remembered */ } setGone(true); };
  return (
    <>
      <div className="banner banner--admin" role="status" data-banner="admin-view">
        <ShieldCheck size={14} aria-hidden="true" />
        <span><strong>You’re viewing as an administrator.</strong>{owner ? <> Owner: <b>{owner.name}</b>.</> : null}</span>
        <span className="banner__acts">
          <button type="button" className="btn btn--sm btn--primary" onClick={() => setTaking(true)}><Crown size={13} />Take ownership</button>
          <button type="button" className="btn btn--sm" onClick={onShare}><Share2 size={13} />Share…</button>
          <button type="button" className="icon-btn" aria-label="Dismiss" onClick={dismiss}><X size={14} /></button>
        </span>
      </div>
      {taking && <TransferDialog open onClose={() => setTaking(false)} toMe projects={[{ id: projectId, name: projectName, ownerName: owner?.name ?? null, ownerId: owner?.id ?? null }]} onDone={() => { void refreshAccess(authApi.access, true); }} />}
    </>
  );
}
