import { useCallback, useEffect, useState } from "react";
import { RefreshCw, Trash2 } from "lucide-react";
import type { ProjectUsageInfo, TreeEntry } from "@typst-collab/shared";
import { Dialog } from "~/ui/Dialog";
import { Tip } from "~/ui/Tooltip";
import { confirmDialog } from "~/ui/confirm";
import { toast } from "~/lib/toasts";
import { api, errorMessage } from "~/lib/api";
import { isAdmin } from "~/lib/auth";
import { formatBytes, relativeTime } from "~/lib/time";
import { adminApi, usageApi } from "./authApi";
import { useAccess } from "./access";
import { useWorkspace } from "~/features/workspace/store";
import { breakdownOf, meterFor, refreshUsage } from "./usage";
import { useStorageNotice } from "./storageNotice";
import { UsageMeter } from "./UsageMeter";
import "./usage.css";

/** The biggest assets of a project, largest first (text files are small and live in the document; assets are what fills storage). */
export function largestAssets(tree: TreeEntry[], n = 8): TreeEntry[] {
  return tree.filter((e) => e.type === "asset" && typeof e.size === "number").sort((a, b) => (b.size ?? 0) - (a.size ?? 0)).slice(0, n);
}

/**
 * Owners (and administrators): where this project's storage goes. Usage figures come from `GET /api/projects/:id/usage`; the largest
 * assets can be deleted from here. Space comes back once nothing (live files or saved versions) refers to the file any more.
 */
export function StorageDialog({ open, onClose, projectId, projectName }: { open: boolean; onClose(): void; projectId: string; projectName: string }) {
  const [u, setU] = useState<ProjectUsageInfo | null>(null);
  const [tree, setTree] = useState<TreeEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    usageApi.project(projectId).then((x) => { setU(x); setError(null); if (x.owner) useStorageNotice.getState().setBase(x.owner.level, x.owner.displayName); void refreshUsage(true); }, (e) => setError(errorMessage(e)));
    api.tree(projectId).then(setTree, () => setTree([]));
  }, [projectId]);
  useEffect(() => { if (open) load(); }, [open, load]);

  const remove = async (e: TreeEntry) => {
    const ok = await confirmDialog({ title: `Delete “${e.path}”?`, message: `${formatBytes(e.size ?? 0)} is removed from the project for everyone. The space is freed once no saved version still contains it.`, confirmLabel: "Delete", danger: true });
    if (!ok) return;
    try { await api.remove(projectId, e.path); toast.success("Deleted", e.path); window.setTimeout(load, 1600); load(); } catch (x) { toast.error("Couldn’t delete it", errorMessage(x)); }
  };
  const recompute = async () => {
    setBusy(true);
    try { await adminApi.recomputeUsage(projectId); await new Promise((r) => setTimeout(r, 400)); load(); toast.success("Usage recounted"); } catch (x) { toast.error("Couldn’t recount", errorMessage(x)); }
    finally { setBusy(false); }
  };

  const inWorkspace = useAccess((a) => a.projectId === projectId);
  const parts = u ? breakdownOf(u) : [];
  const files = u?.limits.maxFilesPerProject;
  const big = tree ? largestAssets(tree) : [];
  return (
    <Dialog open={open} onClose={onClose} title={`Storage of “${projectName}”`} width={600} description="What this project uses of its owner’s storage."
      footer={<>{isAdmin() && <button type="button" className="btn" onClick={() => void recompute()} disabled={busy}><RefreshCw size={14} />Recount</button>}<button type="button" className="btn" onClick={onClose}>Done</button></>}>
      <div className="stor">
        {error && <p className="field__error" role="alert">{error}</p>}
        {!u && !error && <p className="acct__note">Loading…</p>}
        {u && (
          <>
            {u.owner && (
              <section className="stor__sec" aria-label="Owner storage">
                <h3 className="stor__h">{u.owner.displayName}’s storage</h3>
                <UsageMeter used={u.owner.usedBytes} limit={u.owner.limitBytes} />
                <p className="acct__note">Everything the owner has, across all their projects, counts against this one limit.</p>
              </section>
            )}
            <section className="stor__sec" aria-label="This project">
              <h3 className="stor__h">This project <span className="tnum">{formatBytes(u.totalBytes)}</span></h3>
              <div className="stor__stack" role="img" aria-label={parts.map((p) => `${p.label} ${formatBytes(p.bytes)}`).join(", ")}>
                {parts.map((p) => <i key={p.part} className={`stor__seg stor__seg--${p.part}`} style={{ flexGrow: Math.max(p.share, 0.004) }} />)}
              </div>
              <ul className="stor__legend">
                {parts.map((p) => <li key={p.part}><i className={`stor__dot stor__seg--${p.part}`} /><span>{p.label}</span><b className="tnum">{formatBytes(p.bytes)}</b></li>)}
              </ul>
              <p className="acct__note tnum">
                {u.fileCount.toLocaleString("en")} {u.fileCount === 1 ? "file" : "files"}{files ? ` of ${files.toLocaleString("en")} allowed` : ""}
                {u.limits.maxProjectBytes ? ` · size limit ${formatBytes(u.limits.maxProjectBytes)} (${meterFor(u.totalBytes, u.limits.maxProjectBytes).percent} % used)` : ""}
                {" · counted "}{relativeTime(u.updatedAt)}
              </p>
            </section>
            <section className="stor__sec" aria-label="Largest assets">
              <h3 className="stor__h">Largest assets</h3>
              {!tree && <p className="acct__note">Loading…</p>}
              {tree && big.length === 0 && <p className="acct__note">No uploaded assets. Storage is text and versions.</p>}
              <ul className="stor__files">
                {big.map((e) => (
                  <li key={e.path}>
                    <span className="stor__path" title={e.path}>{e.path}</span>
                    <b className="tnum">{formatBytes(e.size ?? 0)}</b>
                    <Tip label="Delete this asset"><button type="button" className="icon-btn icon-btn--sm" aria-label={`Delete ${e.path}`} onClick={() => void remove(e)}><Trash2 size={14} /></button></Tip>
                  </li>
                ))}
              </ul>
              {u.versions && (
                <p className="acct__note stor__versions">
                  {u.versions.count.toLocaleString("en")} saved {u.versions.count === 1 ? "version" : "versions"} use {formatBytes(u.versionBytes)}
                  {u.versions.onlyInVersions.bytes > 0 ? `, of which ${formatBytes(u.versions.onlyInVersions.bytes)} (${u.versions.onlyInVersions.blobs.toLocaleString("en")} ${u.versions.onlyInVersions.blobs === 1 ? "file" : "files"}) exist only in old versions: deleted files whose space comes back when those versions are deleted.` : "."}
                  {inWorkspace && u.versions.count > 0 && <> <button type="button" className="linkish" onClick={() => { onClose(); useWorkspace.getState().setVersionsOpen(true); }}>Manage versions</button></>}
                </p>
              )}
            </section>
          </>
        )}
      </div>
    </Dialog>
  );
}
