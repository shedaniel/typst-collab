import { useEffect, useState } from "react";
import { Copy, HardDrive, ShieldAlert } from "lucide-react";
import { useAuth } from "~/lib/auth";
import { useAccess } from "./access";
import { usageApi } from "./authApi";
import { bannerFor, DROPPED_TTL_MS, useStorageNotice } from "./storageNotice";
import { refreshUsage } from "./usage";
import { StorageDialog } from "./StorageDialog";
import { typedSince } from "./typedStash";
import { toast } from "~/lib/toasts";

/**
 * Keeps the project's storage state fresh for the people who may read it (owners and administrators call
 * `GET /api/projects/:id/usage`; the owner's level drives the banner). Everyone else learns from refusals and dropped edits.
 */
export function useProjectStorage(projectId: string) {
  const accounts = useAuth((s) => s.mode === "accounts" && !s.guest);
  const canManage = useAccess((s) => s.canManage);
  useEffect(() => {
    useStorageNotice.getState().reset();
    if (!accounts) return;
    void refreshUsage();
    if (!canManage) return;
    let live = true;
    const read = () => usageApi.project(projectId).then((u) => { if (live) useStorageNotice.getState().setBase(u.owner?.level ?? null, u.owner?.displayName ?? null); }, () => undefined);
    void read();
    const t = window.setInterval(read, 60_000);
    return () => { live = false; window.clearInterval(t); };
  }, [projectId, accounts, canManage]);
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
