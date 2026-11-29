import { useEffect, useState } from "react";
import { Copy, HardDrive, ShieldAlert } from "lucide-react";
import { useAuth } from "~/lib/auth";
import { refreshAccess, useAccess } from "./access";
import { authApi } from "./authApi";
import { bannerFor, DROPPED_TTL_MS, useStorageNotice } from "./storageNotice";
import { refreshUsage } from "./usage";
import { StorageDialog } from "./StorageDialog";
import { typedSince } from "./typedStash";
import { toast } from "~/lib/toasts";

/**
 * The project's storage state comes with `GET /api/projects/:id/access` (`quotaLevel`): the OWNER's level for everyone, with numbers for
 * owners and admins. It is read when the workspace opens and again on the access refetch triggers (reconnect, window focus) and after a
 * quota refusal; nothing polls.
 */
export function useProjectStorage(projectId: string) {
  const accounts = useAuth((s) => s.mode === "accounts" && !s.guest);
  const quota = useAccess((s) => s.quotaLevel);
  const role = useAccess((s) => s.role);
  const viaAdmin = useAccess((s) => s.viaAdmin);
  useEffect(() => { useStorageNotice.getState().reset(); if (accounts) void refreshUsage(); }, [projectId, accounts]);
  useEffect(() => { if (accounts) useStorageNotice.getState().setQuota(quota, role === "owner" && !viaAdmin); }, [accounts, quota, role, viaAdmin, projectId]);
  // window focus / tab visible again: the owner may have freed space (or filled it) meanwhile
  useEffect(() => {
    if (!accounts) return;
    const again = () => { if (document.visibilityState === "visible") void refreshAccess(authApi.access); };
    document.addEventListener("visibilitychange", again); window.addEventListener("focus", again);
    return () => { document.removeEventListener("visibilitychange", again); window.removeEventListener("focus", again); };
  }, [accounts]);
}

/** The storage banner above the editor. */
export function StorageBanner({ projectId, projectName }: { projectId: string; projectName: string }) {
  const accounts = useAuth((s) => s.mode === "accounts");
  const s = useStorageNotice();
  const role = useAccess((a) => a.role);
  const viaAdmin = useAccess((a) => a.viaAdmin);
  const isOwner = role === "owner" && !viaAdmin;
  const isAdmin = useAuth((x) => x.me?.user.role === "admin");
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  // re-evaluate while an edit was refused: the banner leaves 20 s after the last one
  useEffect(() => {
    if (!s.dropped) return;
    setNow(Date.now());
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    const stop = window.setTimeout(() => window.clearInterval(t), DROPPED_TTL_MS + 1500);
    return () => { window.clearInterval(t); window.clearTimeout(stop); };
  }, [s.dropped]);
  if (!accounts) return null;
  const b = bannerFor(s, s.dropped ? now : Date.now(), { isOwner, isAdmin: !!isAdmin });
  if (!b) return null;
  return (
    <>
      <div className={`banner banner--${b.kind === "soft" ? "wait" : "off"}`} role={b.kind === "soft" ? "status" : "alert"} data-banner={b.kind}>
        {b.kind === "soft" ? <HardDrive size={14} aria-hidden="true" /> : <ShieldAlert size={14} aria-hidden="true" />}
        <span><strong>{b.title}.</strong> {b.text}</span>
        {b.kind === "unsaved" && typedSince(120_000) && (
          <button type="button" className="btn btn--sm banner__act" onClick={() => { const t = typedSince(120_000); void navigator.clipboard?.writeText(t).then(() => toast.success("Copied what you typed", `${t.length.toLocaleString("en")} characters. Paste it again once there is room.`), () => toast.error("Couldn’t copy it")); }}><Copy size={13} />Copy what I typed</button>
        )}
        {b.action === "storage" && <button type="button" className={`btn btn--sm${b.kind === "unsaved" && typedSince(120_000) ? "" : " banner__act"}`} onClick={() => setOpen(true)}>Open Storage</button>}
      </div>
      {b.action === "storage" && <StorageDialog open={open} onClose={() => setOpen(false)} projectId={projectId} projectName={projectName} />}
    </>
  );
}
