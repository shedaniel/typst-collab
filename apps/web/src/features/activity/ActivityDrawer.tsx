import { useEffect, useMemo, useReducer, useState } from "react";
import { Bot, FilePen, FilePlus2, FileX2, FolderInput, History, MessageSquare, PackageOpen, PenLine, RotateCcw, Upload } from "lucide-react";
import type { ActivityEvent, ActivityKind } from "@typst-collab/shared";
import { getAssets, getFiles } from "@typst-collab/shared";
import type { CollabSession } from "~/features/collab/session";
import { useWorkspace } from "~/features/workspace/store";
import { useReview } from "~/features/review/store";
import { Dialog } from "~/ui/Dialog";
import { Avatar } from "~/ui/Avatar";
import { useUi } from "~/lib/uiStore";
import { ipLabel } from "~/lib/ip";
import { toast } from "~/lib/toasts";
import { absoluteTime, relativeTime } from "~/lib/time";
import { describe, filterEvents, groupByDay, isAgentEvent, type ActorFilter, type KindGroup } from "./model";
import { useActivity } from "./store";
import "./activity.css";

const ICON: Record<ActivityKind, typeof Bot> = {
  edit: PenLine, create: FilePlus2, delete: FileX2, rename: FolderInput, upload: Upload, import: PackageOpen,
  version: History, restore: RotateCcw, comment: MessageSquare, "agent-session": Bot, "agent-change": Bot, authors: Bot, // (`authors` is an SSE-only signal: refetch the author list, never shown)
};
const GROUPS: { id: KindGroup; label: string }[] = [{ id: "edits", label: "Edits" }, { id: "files", label: "Files" }, { id: "comments", label: "Comments" }, { id: "versions", label: "Versions" }];
const UNKNOWN = { name: "Someone", icon: "otter", color: "#8b8f98" };

export function ActivityDrawer({ session }: { session: CollabSession }) {
  const { open, setOpen, events, loading, error, hasMore, loadingOlder, live, loadOlder, retry } = useActivity();
  const [actor, setActor] = useState<ActorFilter>("everyone");
  const [kinds, setKinds] = useState<Set<KindGroup>>(new Set());
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => { if (!open) return; const t = window.setInterval(tick, 30_000); return () => window.clearInterval(t); }, [open]);

  const shown = useMemo(() => filterEvents(events, actor, kinds), [events, actor, kinds]);
  const groups = useMemo(() => groupByDay(shown), [shown]);
  const toggleKind = (k: KindGroup) => setKinds((s) => { const n = new Set(s); if (!n.delete(k)) n.add(k); return n; });

  const go = (e: ActivityEvent) => {
    const ws = useWorkspace.getState();
    if (e.kind === "agent-session" && e.versionId) { setOpen(false); useReview.getState().open(e.versionId); return; }
    if ((e.kind === "version" || e.kind === "restore" || e.kind === "import") && e.versionId) { setOpen(false); ws.setVersionsOpen(true); return; }
    const target = e.kind === "rename" ? e.detail?.split(" → ")[1] ?? e.path : e.path;
    if (!target) return;
    if (!getFiles(session.doc).has(target) && !getAssets(session.doc).has(target)) { toast.info("That file is gone", `${target} was deleted or renamed since.`); return; }
    setOpen(false);
    ws.open(target, { pin: true });
    if (e.kind === "comment") { useUi.getState().set("sidebarOpen", true); useUi.getState().set("sidebarTab", "comments"); }
  };

  return (
    <Dialog open={open} onClose={() => setOpen(false)} variant="drawer" width={460} title="Activity" description="Everything that happened in this project, as it happens.">
      <div className="act__bar">
        <div className="segmented" role="group" aria-label="Who">
          {(["everyone", "people", "agents"] as ActorFilter[]).map((a) => (
            <button key={a} type="button" aria-pressed={actor === a} onClick={() => setActor(a)}>{a === "everyone" ? "Everyone" : a === "people" ? "People" : <><Bot size={13} /> Agents</>}</button>
          ))}
        </div>
        <span className={`act__live act__live--${live}`} role="status">{live === "live" ? "Live" : live === "connecting" ? "Connecting…" : "Reconnecting…"}</span>
      </div>
      <div className="act__chips" role="group" aria-label="Kinds">
        {GROUPS.map((g) => <button key={g.id} type="button" className="chip" aria-pressed={kinds.has(g.id)} onClick={() => toggleKind(g.id)}>{g.label}</button>)}
        {kinds.size > 0 && <button type="button" className="chip chip--clear" onClick={() => setKinds(new Set())}>Clear</button>}
      </div>

      {loading && !events.length && <div className="act__skel" aria-busy="true">{[0, 1, 2, 3, 4].map((i) => <div key={i} className="skeleton" style={{ opacity: 1 - i * 0.16 }} />)}</div>}
      {error && !events.length && (
        <div className="act__state" role="alert"><p>Couldn’t load the activity: {error}</p><button type="button" className="btn btn--sm" onClick={retry}>Try again</button></div>
      )}
      {!loading && !error && events.length === 0 && <div className="act__state"><p className="act__state-title">Quiet so far</p><p>Edits, comments, uploads and versions show up here the moment they happen.</p></div>}
      {events.length > 0 && shown.length === 0 && <div className="act__state"><p>Nothing matches these filters.</p></div>}

      <div className="act__list">
        {groups.map((g) => (
          <section key={g.day} className="act__day">
            <h3 className="act__day-title">{g.day}</h3>
            <ol className="act__events">{g.events.map((e) => <Row key={e.id} e={e} onOpen={() => go(e)} />)}</ol>
          </section>
        ))}
        {hasMore && shown.length > 0 && (
          <button type="button" className={`btn btn--sm act__older${loadingOlder ? " is-busy" : ""}`} disabled={loadingOlder} onClick={() => void loadOlder()}>Load older</button>
        )}
      </div>
    </Dialog>
  );
}

function Row({ e, onOpen }: { e: ActivityEvent; onOpen(): void }) {
  const Icon = ICON[e.kind] ?? FilePen;
  const agent = isAgentEvent(e);
  const s = describe(e);
  const who = e.actor ?? UNKNOWN;
  const actionable = !!(e.path || e.versionId);
  const stat = e.kind === "edit" ? s.extra?.match(/^\+(\d+)\s*[−-](\d+)$/) : null;
  return (
    <li>
      <button type="button" className={`arow${agent ? " arow--agent" : ""}`} onClick={onOpen} disabled={!actionable} title={e.actor?.ip ? `${who.name} · ${ipLabel(e.actor.ip)}` : who.name}>
        <span className="arow__avatar"><Avatar identity={who} size={26} /><span className="arow__icon" aria-hidden="true"><Icon size={10} strokeWidth={2.4} /></span></span>
        <span className="arow__main">
          <span className="arow__line">
            <strong className="arow__who">{who.name}</strong>
            {agent && <span className="arow__chip">agent</span>}
            {" "}{s.verb}{s.object && <> <code className="arow__path">{s.object}</code></>}
            {stat ? <span className="arow__stat tnum"> · <ins>+{stat[1]}</ins> <del>−{stat[2]}</del></span> : s.extra && <span className="arow__extra"> · {s.extra}</span>}
          </span>
          <time className="arow__time" dateTime={new Date(e.at).toISOString()} title={absoluteTime(e.at)}>{relativeTime(e.at)}</time>
        </span>
        {e.kind === "agent-session" && <span className="arow__cta">Review</span>}
      </button>
    </li>
  );
}
