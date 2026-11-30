import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowRightLeft, ChevronLeft, ChevronRight, Crown, ExternalLink, HardDrive, MoreHorizontal, Trash2, X } from "lucide-react";
import { Link } from "react-router-dom";
import type { AdminProjectRow, AdminUser } from "@typst-collab/shared";
import { Menu, useMenu, type MenuItem } from "~/ui/Menu";
import { confirmDialog } from "~/ui/confirm";
import { toast } from "~/lib/toasts";
import { api, errorMessage } from "~/lib/api";
import { formatBytes, relativeTime, absoluteTime } from "~/lib/time";
import { adminApi, type AdminProjectSort } from "./authApi";
import { StorageDialog } from "./StorageDialog";
import { TransferDialog } from "./TransferDialog";
import { matchesOwner, nextSelection, type OwnerFilter, type TransferTarget } from "./ownership-transfer";
import { useAuth } from "~/lib/auth";
import { dismissUpgradeNote, showUpgradeNote, UPGRADE_NOTE } from "~/features/home/copy";

const asTarget = (r: AdminProjectRow): TransferTarget => ({ id: r.id, name: r.name, ownerName: r.ownerName, ownerId: r.ownerId });
/** With an owner filter the whole list is fetched (the API has no owner parameter) and paged here. */
const ALL = 1000;

const PAGE = 25;
export const PROJECT_SORTS: { id: AdminProjectSort; label: string }[] = [
  { id: "updated", label: "Last activity" }, { id: "size", label: "Size" }, { id: "files", label: "Files" }, { id: "name", label: "Name" }, { id: "owner", label: "Owner" }, { id: "created", label: "Created" },
];

/** "Showing 26 to 50 of 132". */
export function rangeText(offset: number, shown: number, total: number): string {
  return total === 0 ? "No projects" : `Showing ${offset + 1} to ${offset + shown} of ${total.toLocaleString("en")}`;
}

type RowAction = "storage" | "take" | "transfer" | "delete";
function RowMenu({ row, mine, onAction }: { row: AdminProjectRow; mine: boolean; onAction(k: RowAction): void }) {
  const m = useMenu();
  const items: MenuItem[] = [
    ...(mine ? [] : [{ id: "take", label: "Take ownership", icon: <Crown size={14} />, onSelect: () => onAction("take") }]),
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
  const me = useAuth((a) => a.me?.user);
  const [transfer, setTransfer] = useState<{ rows: AdminProjectRow[]; toMe: boolean } | null>(null);
  const [owner, setOwner] = useState<OwnerFilter>("any");
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [picked, setPicked] = useState<ReadonlyMap<string, AdminProjectRow>>(new Map());
  const last = useRef<string | null>(null);
  const [noteGone, setNoteGone] = useState(false);
  const showNote = !noteGone && showUpgradeNote(me, data?.projects ?? []);
  useEffect(() => { adminApi.users().then(setUsers, () => setUsers([])); }, []);
  const [details, setDetails] = useState<AdminProjectRow | null>(null);
  useEffect(() => { const t = window.setTimeout(() => { setTerm(q.trim()); setOffset(0); }, 250); return () => window.clearTimeout(t); }, [q]);
  const filtered = owner !== "any";
  const load = useCallback(() => { adminApi.projects(filtered ? { q: term, sort, limit: ALL, offset: 0 } : { q: term, sort, limit: PAGE, offset }).then((r) => { setData(r); setError(null); }, (e) => setError(errorMessage(e))); }, [term, sort, offset, filtered]);
  useEffect(load, [load]);
  const matching = useMemo(() => (data?.projects ?? []).filter((p) => matchesOwner(owner, p.ownerId, me?.id ?? "")), [data, owner, me?.id]);
  const rows = filtered ? matching.slice(offset, offset + PAGE) : matching;
  const total = filtered ? matching.length : data?.total ?? 0;
  const rowIds = rows.map((r) => r.id);
  const chosen = [...picked.values()];
  const notMine = chosen.filter((r) => r.ownerId !== me?.id);
  const select = (r: AdminProjectRow, shift: boolean) => {
    const next = nextSelection(new Set(picked.keys()), rowIds, r.id, last.current, shift);
    setPicked((cur) => { const m = new Map<string, AdminProjectRow>(); for (const id of next) { const row = cur.get(id) ?? rows.find((x) => x.id === id); if (row) m.set(id, row); } return m; });
    last.current = r.id;
  };
  const setAll = (on: boolean) => { setPicked((cur) => { const m = new Map(cur); for (const r of rows) { if (on) m.set(r.id, r); else m.delete(r.id); } return m; }); last.current = null; };
  const done = () => { setTransfer(null); setPicked(new Map()); load(); };
  const biggest = useMemo(() => Math.max(1, ...(data?.projects ?? []).map((p) => p.totalBytes)), [data]);

  const act = async (r: AdminProjectRow, k: RowAction) => {
    if (k === "storage") setDetails(r);
    else if (k === "transfer") setTransfer({ rows: [r], toMe: false });
    else if (k === "take") setTransfer({ rows: [r], toMe: true });
    else {
      const ok = await confirmDialog({ title: `Delete “${r.name}”?`, message: `Every file, asset and version (${formatBytes(r.totalBytes)}) is removed for everyone, including ${r.ownerName ?? "its owner"}. This cannot be undone.`, confirmLabel: "Delete project", danger: true });
      if (!ok) return;
      try { await api.deleteProject(r.id); toast.success(`Deleted “${r.name}”`); load(); } catch (e) { toast.error("Couldn’t delete the project", errorMessage(e)); }
    }
  };

  return (
    <div className="acct__col acct__col--wide">
      <h1 className="acct__h">Projects</h1>
      <div className="adm__tools">
        <input className="input adm__search" type="search" placeholder="Search name, owner or id" aria-label="Search projects" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="input aud__sel" aria-label="Filter by owner" value={owner} onChange={(e) => { setOwner(e.target.value as OwnerFilter); setOffset(0); setPicked(new Map()); }}>
          <option value="any">Any owner</option><option value="not-me">Owned by someone else</option>
          {users.filter((u) => u.id !== me?.id).map((u) => <option key={u.id} value={`user:${u.id}`}>Owned by {u.displayName}</option>)}
        </select>
        <select className="input aud__sel" aria-label="Sort by" value={sort} onChange={(e) => { setSort(e.target.value as AdminProjectSort); setOffset(0); }}>
          {PROJECT_SORTS.map((s) => <option key={s.id} value={s.id}>Sort: {s.label}</option>)}
        </select>
        <span className="acct__note tnum" style={{ marginLeft: "auto" }}>{data ? rangeText(offset, rows.length, total) : ""}</span>
      </div>
      {error && <p className="field__error" role="alert">{error}</p>}
      {showNote && <div className="home__note" role="note"><Crown size={15} aria-hidden="true" /><p>{UPGRADE_NOTE}</p><button type="button" className="icon-btn" aria-label="Dismiss this note" onClick={() => { setNoteGone(true); if (me) dismissUpgradeNote(me.id); }}><X size={14} /></button></div>}
      {chosen.length > 0 && (
        <div className="home__bulk" role="region" aria-label="Selected projects">
          <b>{chosen.length} selected</b>
          {notMine.length > 0 && <button type="button" className="btn btn--sm btn--primary" onClick={() => setTransfer({ rows: notMine, toMe: true })}><Crown size={13} />Take ownership of selected{notMine.length !== chosen.length ? ` (${notMine.length})` : ""}</button>}
          <button type="button" className="btn btn--sm" onClick={() => setTransfer({ rows: chosen, toMe: false })}><ArrowRightLeft size={13} />Transfer selected to…</button>
          <button type="button" className="btn btn--sm btn--ghost" onClick={() => setPicked(new Map())}>Clear</button>
        </div>
      )}
      <div className="adm__wrap">
        <table className="adm__table">
          <thead><tr><th scope="col" style={{ width: 28 }}><input type="checkbox" aria-label="Select all projects on this page" checked={rows.length > 0 && rows.every((r) => picked.has(r.id))} onChange={(e) => setAll(e.target.checked)} /></th><th scope="col">Project</th><th scope="col">Owner</th><th scope="col">Size</th><th scope="col" className="adm__num">Files</th><th scope="col" className="adm__num" title="Members · active share links">Members · links</th><th scope="col">Last activity</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {!data && !error && <tr><td colSpan={8} className="acct__note">Loading…</td></tr>}
            {data && rows.length === 0 && <tr><td colSpan={8} className="acct__note">{term ? `No projects match “${term}”.` : "No projects yet."}</td></tr>}
            {rows.map((p) => (
              <tr key={p.id} className={picked.has(p.id) ? "is-selected" : undefined}>
                <td><input type="checkbox" aria-label={`Select ${p.name}`} checked={picked.has(p.id)} onChange={() => { /* onClick knows about Shift */ }} onClick={(e) => select(p, e.shiftKey)} /></td>
                <td><div style={{ minWidth: 0 }}><b className="prj__name">{p.name}</b><small className="prj__id">{p.id}</small></div></td>
                <td><span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>{p.ownerName ?? <span className="acct__note">nobody</span>}{p.ownerId !== me?.id && <button type="button" className="btn btn--sm btn--primary" onClick={() => void act(p, "take")}><Crown size={12} />Take ownership</button>}</span></td>
                <td><div className="prj__size"><span className="tnum">{formatBytes(p.totalBytes)}</span><i className="prj__bar" aria-hidden="true"><b style={{ width: `${Math.max(2, (p.totalBytes / biggest) * 100)}%` }} /></i></div></td>
                <td className="adm__num">{p.fileCount}</td>
                <td className="adm__num" title={`${p.memberCount} members, ${p.linkCount} active links`}>{p.memberCount} · {p.linkCount}</td>
                <td title={absoluteTime(p.updatedAt)}>{relativeTime(p.updatedAt)}</td>
                <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                  <Link to={`/p/${p.id}`} className="icon-btn icon-btn--sm" aria-label={`Open ${p.name}`} title="Open"><ExternalLink size={14} /></Link>
                  <RowMenu row={p} mine={p.ownerId === me?.id} onAction={(k) => void act(p, k)} />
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
      {transfer && <TransferDialog open onClose={() => setTransfer(null)} projects={transfer.rows.map(asTarget)} toMe={transfer.toMe} onDone={done} />}
      <StorageDialog open={!!details} onClose={() => setDetails(null)} projectId={details?.id ?? ""} projectName={details?.name ?? ""} />
    </div>
  );
}
