import { canEditNow, noteReadOnly } from "~/features/auth/access";
import { lazy, Suspense, useState } from "react";
import { Bookmark, Clock, RotateCcw, Save } from "lucide-react";
import type { VersionSummary } from "@typst-collab/shared";
import { Dialog } from "~/ui/Dialog";
import { Avatar } from "~/ui/Avatar";
import { HoverCard } from "~/ui/HoverCard";
import { api, errorMessage } from "~/lib/api";
import { useAsync } from "~/lib/useAsync";
import { absoluteTime, formatBytes, relativeTime } from "~/lib/time";
import { toast } from "~/lib/toasts";
import { confirmDialog } from "~/ui/confirm";
import type { CollabSession } from "~/features/collab/session";
import "./versions.css";

const VersionCompare = lazy(() => import("./VersionCompare"));

const KIND_LABEL: Record<VersionSummary["kind"], string> = { agent: "By an AI agent", auto: "Auto-saved", manual: "Saved", "pre-restore": "Before a restore", import: "Imported" };

function dayLabel(ts: number): string {
  const d = new Date(ts), now = new Date();
  const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
}

export function VersionsDrawer({ open, onClose, projectId, session }: { open: boolean; onClose(): void; projectId: string; session: CollabSession }) {
  const versions = useAsync(() => (open ? api.versions(projectId) : Promise.resolve([] as VersionSummary[])), [open, projectId]);
  const [label, setLabel] = useState("");
  const [saving, setSaving] = useState(false);
  const [selected, setSelected] = useState<VersionSummary | null>(null);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEditNow()) { noteReadOnly("save versions"); return; }
    setSaving(true);
    try {
      await api.createVersion(projectId, label.trim() || undefined);
      setLabel("");
      toast.success("Version saved");
      versions.reload();
    } catch (err) { toast.error("Couldn’t save the version", errorMessage(err)); }
    finally { setSaving(false); }
  };

  const restore = async (v: VersionSummary) => {
    if (!canEditNow()) { noteReadOnly("restore versions"); return; }
    const ok = await confirmDialog({
      title: "Restore this version?",
      message: `The project returns to how it was ${absoluteTime(v.createdAt)}, for everyone. Your current state is saved first, so you can undo this from the list.`,
      confirmLabel: "Restore",
    });
    if (!ok) return;
    try {
      await api.restoreVersion(projectId, v.id);
      toast.success("Version restored");
      setSelected(null);
      onClose();
    } catch (err) { toast.error("Couldn’t restore", errorMessage(err)); }
  };

  const groups: [string, VersionSummary[]][] = [];
  for (const v of versions.data ?? []) {
    const k = dayLabel(v.createdAt);
    const last = groups[groups.length - 1];
    if (last && last[0] === k) last[1].push(v); else groups.push([k, [v]]);
  }

  const close = () => { setSelected(null); onClose(); };

  return (
    <Dialog
      open={open} onClose={close} variant="drawer" width={selected ? 1180 : 460} title={selected ? "Compare versions" : "Version history"}
      description={selected ? undefined : "Snapshots are taken automatically while you work. Save a named one before a big change."}
    >
      {selected ? (
        <Suspense fallback={<div className="vlist__loading"><span className="spinner" /> Loading comparison</div>}>
          <VersionCompare session={session} projectId={projectId} version={selected} onBack={() => setSelected(null)} onRestore={() => void restore(selected)} />
        </Suspense>
      ) : (
        <>
          <form className="vsave" onSubmit={save}>
            <input className="input" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Name this moment, e.g. “Before restructuring”" maxLength={80} aria-label="Version name" />
            <button type="submit" className={`btn btn--primary${saving ? " is-busy" : ""}`} disabled={saving}><Save size={14} /> Save</button>
          </form>
          {versions.loading && !versions.data && <div className="vlist__loading"><span className="spinner" /> Loading history</div>}
          {versions.error && <p className="field__error" role="alert">Couldn’t load history: {versions.error.message}</p>}
          {versions.data?.length === 0 && <p className="vlist__empty">No snapshots yet. The first one appears a few minutes after you start editing, or save one now.</p>}
          <div className="vlist">
            {groups.map(([day, list]) => (
              <section key={day} className="vday">
                <h3 className="vday__title">{day}</h3>
                <ol className="vday__list">
                  {list.map((v) => (
                    <li key={v.id} className={`vrow vrow--${v.kind}`}>
                      <span className="vrow__mark" aria-hidden="true">{v.kind === "manual" ? <Bookmark size={13} /> : v.kind === "pre-restore" ? <RotateCcw size={13} /> : <Clock size={13} />}</span>
                      <div className="vrow__main">
                        <HoverCard placement="bottom-start" content={<div className="hcard__body"><div className="hcard__title">{v.label ?? KIND_LABEL[v.kind]}</div><dl className="hcard__meta"><dt>Saved</dt><dd>{absoluteTime(v.createdAt)}</dd>{v.author && <><dt>By</dt><dd className="hcard__viewer"><Avatar identity={v.author} size={14} />{v.author.name}</dd></>}<dt>Contents</dt><dd className="tnum">{v.fileCount} files, {v.assetCount} assets, {formatBytes(v.textBytes)} of text</dd></dl></div>}><div className="vrow__title">{v.label ?? KIND_LABEL[v.kind]}{v.label && v.kind !== "manual" && <span className="badge">{KIND_LABEL[v.kind]}</span>}</div></HoverCard>
                        <div className="vrow__meta">
                          <time title={absoluteTime(v.createdAt)} className="tnum">{new Date(v.createdAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })} · {relativeTime(v.createdAt)}</time>
                          {v.author && <span className="vrow__by"><Avatar identity={v.author} size={14} />{v.author.name}</span>}
                          <span className="tnum">{v.fileCount} files · {formatBytes(v.textBytes)}</span>
                        </div>
                      </div>
                      <button type="button" className="btn btn--sm" onClick={() => setSelected(v)}>Compare</button>
                    </li>
                  ))}
                </ol>
              </section>
            ))}
          </div>
        </>
      )}
    </Dialog>
  );
}
