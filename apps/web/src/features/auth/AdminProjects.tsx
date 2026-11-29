import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowRightLeft, ChevronLeft, ChevronRight, ExternalLink, HardDrive, MoreHorizontal, Trash2 } from "lucide-react";
import { Link } from "react-router-dom";
import type { AdminProjectRow, AdminUser, MemberRole } from "@typst-collab/shared";
import { Dialog } from "~/ui/Dialog";
import { Menu, useMenu, type MenuItem } from "~/ui/Menu";
import { confirmDialog } from "~/ui/confirm";
import { toast } from "~/lib/toasts";
import { api, errorMessage } from "~/lib/api";
import { formatBytes, relativeTime, absoluteTime } from "~/lib/time";
import { adminApi, type AdminProjectSort } from "./authApi";
import { StorageDialog } from "./StorageDialog";

const PAGE = 25;
export const PROJECT_SORTS: { id: AdminProjectSort; label: string }[] = [
  { id: "updated", label: "Last activity" }, { id: "size", label: "Size" }, { id: "files", label: "Files" }, { id: "name", label: "Name" }, { id: "owner", label: "Owner" }, { id: "created", label: "Created" },
];

/** "Showing 26 to 50 of 132". */
export function rangeText(offset: number, shown: number, total: number): string {
  return total === 0 ? "No projects" : `Showing ${offset + 1} to ${offset + shown} of ${total.toLocaleString("en")}`;
}

function TransferDialog({ row, onClose, onDone }: { row: AdminProjectRow | null; onClose(): void; onDone(): void }) {
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [to, setTo] = useState(""); const [keep, setKeep] = useState<"none" | MemberRole>("none");
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (row) { setTo(""); setKeep("none"); setError(null); adminApi.users().then((u) => setUsers(u.filter((x) => !x.disabled && x.id !== row.ownerId)), () => setUsers([])); } }, [row]);
  const go = async () => {
    if (!row || !to) return;
    setBusy(true); setError(null);
    try { await adminApi.transferProject(row.id, to, keep === "none" ? false : keep); toast.success(`Transferred “${row.name}”`); onDone(); } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  };
  return (
    <Dialog open={!!row} onClose={onClose} title={`Transfer “${row?.name ?? ""}”`} width={460} description="The new owner’s storage is charged from now on. This is recorded in the audit log."
      footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn btn--primary" disabled={!to || busy} onClick={() => void go()}><ArrowRightLeft size={14} />{busy ? "Transferring…" : "Transfer"}</button></>}>
      <div className="acct__form" style={{ maxWidth: "none" }}>
        <div className="field"><label className="field__label" htmlFor="tr-to">New owner</label>
          <select id="tr-to" className="input" value={to} onChange={(e) => setTo(e.target.value)}><option value="">Choose a user…</option>{users.map((u) => <option key={u.id} value={u.id}>{u.displayName} (@{u.username})</option>)}</select></div>
        <div className="field"><label className="field__label" htmlFor="tr-keep">The previous owner</label>
          <select id="tr-keep" className="input" value={keep} onChange={(e) => setKeep(e.target.value as "none" | MemberRole)}>
            <option value="none">Loses access</option><option value="editor">Stays as editor</option><option value="commenter">Stays as commenter</option><option value="viewer">Stays as viewer</option></select></div>
        {error && <p className="field__error" role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}

function RowMenu({ row, onAction }: { row: AdminProjectRow; onAction(k: "storage" | "transfer" | "delete"): void }) {
  const m = useMenu();
  const items: MenuItem[] = [
    { id: "storage", label: "Storage details…", icon: <HardDrive size={14} />, onSelect: () => onAction("storage") },
    { id: "transfer", label: "Transfer…", icon: <ArrowRightLeft size={14} />, onSelect: () => onAction("transfer") },
    { separator: true },
    { id: "delete", label: "Delete…", icon: <Trash2 size={14} />, danger: true, onSelect: () => onAction("delete") },
  ];
  return (<><button ref={m.ref} type="button" className="icon-btn icon-btn--sm" aria-label={`Actions for ${row.name}`} aria-haspopup="menu" aria-expanded={m.open} onClick={m.toggle}><MoreHorizontal size={16} /></button><Menu items={items} anchor={m.ref} open={m.open} onClose={m.close} placement="bottom-end" label={`Actions for ${row.name}`} /></>);
}

/** `/admin/projects`: every project on the server, by size or last activity, with owner, people and links. */
export function ProjectsPanel() {
  const [q, setQ] = useState(""); const [term, setTerm] = useState("");
  const [sort, setSort] = useState<AdminProjectSort>("updated");
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<{ projects: AdminProjectRow[]; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [transfer, setTransfer] = useState<AdminProjectRow | null>(null);
  const [details, setDetails] = useState<AdminProjectRow | null>(null);
  useEffect(() => { const t = window.setTimeout(() => { setTerm(q.trim()); setOffset(0); }, 250); return () => window.clearTimeout(t); }, [q]);
  const load = useCallback(() => { adminApi.projects({ q: term, sort, limit: PAGE, offset }).then((r) => { setData(r); setError(null); }, (e) => setError(errorMessage(e))); }, [term, sort, offset]);
  useEffect(load, [load]);
  const total = data?.total ?? 0;
  const biggest = useMemo(() => Math.max(1, ...(data?.projects ?? []).map((p) => p.totalBytes)), [data]);

  const act = async (r: AdminProjectRow, k: "storage" | "transfer" | "delete") => {
    if (k === "storage") setDetails(r);
    else if (k === "transfer") setTransfer(r);
    else {
      const ok = await confirmDialog({ title: `Delete “${r.name}”?`, message: `Every file, asset and version (${formatBytes(r.totalBytes)}) is removed for everyone, including ${r.ownerName ?? "its owner"}. This cannot be undone.`, confirmLabel: "Delete project", danger: true });
      if (!ok) return;
      try { await api.deleteProject(r.id); toast.success(`Deleted “${r.name}”`); load(); } catch (e) { toast.error("Couldn’t delete the project", errorMessage(e)); }
    }
  };

  return (
    <div className="acct__col" style={{ maxWidth: 1100 }}>
      <h1 className="acct__h">Projects</h1>
      <div className="adm__tools">
        <input className="input adm__search" type="search" placeholder="Search name, owner or id" aria-label="Search projects" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="input aud__sel" aria-label="Sort by" value={sort} onChange={(e) => { setSort(e.target.value as AdminProjectSort); setOffset(0); }}>
          {PROJECT_SORTS.map((s) => <option key={s.id} value={s.id}>Sort: {s.label}</option>)}
        </select>
        <span className="acct__note tnum" style={{ marginLeft: "auto" }}>{data ? rangeText(offset, data.projects.length, total) : ""}</span>
      </div>
      {error && <p className="field__error" role="alert">{error}</p>}
      <div className="adm__wrap">
        <table className="adm__table">
          <thead><tr><th scope="col">Project</th><th scope="col">Owner</th><th scope="col">Size</th><th scope="col" className="adm__num">Files</th><th scope="col" className="adm__num" title="Members · active share links">Members · links</th><th scope="col">Last activity</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {!data && !error && <tr><td colSpan={7} className="acct__note">Loading…</td></tr>}
            {data && data.projects.length === 0 && <tr><td colSpan={7} className="acct__note">{term ? `No projects match “${term}”.` : "No projects yet."}</td></tr>}
            {data?.projects.map((p) => (
              <tr key={p.id}>
                <td><div style={{ minWidth: 0 }}><b className="prj__name">{p.name}</b><small className="prj__id">{p.id}</small></div></td>
                <td>{p.ownerName ?? <span className="acct__note">nobody</span>}</td>
                <td><div className="prj__size"><span className="tnum">{formatBytes(p.totalBytes)}</span><i className="prj__bar" aria-hidden="true"><b style={{ width: `${Math.max(2, (p.totalBytes / biggest) * 100)}%` }} /></i></div></td>
                <td className="adm__num">{p.fileCount}</td>
                <td className="adm__num" title={`${p.memberCount} members, ${p.linkCount} active links`}>{p.memberCount} · {p.linkCount}</td>
                <td title={absoluteTime(p.updatedAt)}>{relativeTime(p.updatedAt)}</td>
                <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                  <Link to={`/p/${p.id}`} className="icon-btn icon-btn--sm" aria-label={`Open ${p.name}`} title="Open"><ExternalLink size={14} /></Link>
                  <RowMenu row={p} onAction={(k) => void act(p, k)} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {total > PAGE && (
        <div className="adm__tools" style={{ justifyContent: "center" }}>
          <button type="button" className="btn btn--sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}><ChevronLeft size={14} />Previous</button>
          <span className="acct__note tnum">Page {Math.floor(offset / PAGE) + 1} of {Math.ceil(total / PAGE)}</span>
          <button type="button" className="btn btn--sm" disabled={offset + PAGE >= total} onClick={() => setOffset(offset + PAGE)}>Next<ChevronRight size={14} /></button>
        </div>
      )}
      <TransferDialog row={transfer} onClose={() => setTransfer(null)} onDone={() => { setTransfer(null); load(); }} />
      <StorageDialog open={!!details} onClose={() => setDetails(null)} projectId={details?.id ?? ""} projectName={details?.name ?? ""} />
    </div>
  );
}
