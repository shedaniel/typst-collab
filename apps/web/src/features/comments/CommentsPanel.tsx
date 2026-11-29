import { useCallback, useDeferredValue, useMemo, useState } from "react";
import { Eye, EyeOff, Search, UserRound } from "lucide-react";
import { basename } from "@typst-collab/shared";
import type { CollabSession } from "~/features/collab/session";
import { FileIcon } from "~/features/files/fileIcons";
import { Avatar } from "~/ui/Avatar";
import { Tip } from "~/ui/Tooltip";
import { Kbd } from "~/ui/Kbd";
import { useIdentity } from "~/lib/identity";
import { isMine } from "~/features/auth/ownership";
import { absoluteTime, relativeTime } from "~/lib/time";
import { useThreads } from "./actions";
import { countThreads, groupByFile, isOpen, isOrphaned, matchesFilter, type KindFilter, type StatusFilter, type ThreadEntry, type ThreadFilter } from "./model";
import { revealThread } from "./navigate";
import { useCommentUi } from "./store";
import { KindIcon } from "./ThreadView";
import { plainText } from "./Markdown";
import "./comments.css";

const KINDS: { id: KindFilter; label: string }[] = [
  { id: "all", label: "All" }, { id: "comment", label: "Comments" }, { id: "suggestion", label: "Suggestions" }, { id: "pin", label: "Pins" },
];

export function CommentsPanel({ session }: { session: CollabSession }) {
  const threads = useThreads(session.doc);
  const myName = useIdentity((s) => s.identity.name);
  const showResolved = useCommentUi((s) => s.showResolved);
  const setUi = useCommentUi((s) => s.set);
  const [filter, setFilter] = useState<ThreadFilter>({ status: "open", kind: "all", mine: false, query: "" });
  const query = useDeferredValue(filter.query);
  const patch = (p: Partial<ThreadFilter>) => setFilter((f) => ({ ...f, ...p }));

  // each filter row counts what it would show with the other filters applied
  const mineOf = useCallback((a: ThreadEntry["author"] | undefined) => isMine(a, myName), [myName]);
  const counts = useMemo(() => countThreads(threads.filter((t) => matchesFilter(t, { ...filter, query, status: "all" }, myName, mineOf))), [threads, filter, query, myName, mineOf]);
  const kindCounts = useMemo(() => countThreads(threads.filter((t) => matchesFilter(t, { ...filter, query, kind: "all" }, myName, mineOf))), [threads, filter, query, myName, mineOf]);
  const groups = useMemo(() => groupByFile(threads.filter((t) => matchesFilter(t, { ...filter, query }, myName, mineOf))), [threads, filter, query, myName, mineOf]);

  return (
    <section className="cpanel" aria-label="Comments">
      <div className="cpanel__head">
        <label className="cpanel__search">
          <Search size={13} aria-hidden="true" />
          <input className="input" value={filter.query} onChange={(e) => patch({ query: e.target.value })} placeholder="Search comments" aria-label="Search comments" />
        </label>
        <Tip label={showResolved ? "Hide resolved in the editor" : "Show resolved in the editor"}>
          <button type="button" className={`icon-btn icon-btn--sm${showResolved ? " is-on" : ""}`} aria-pressed={showResolved} aria-label="Show resolved threads in the editor" onClick={() => setUi({ showResolved: !showResolved })}>
            {showResolved ? <Eye size={14} /> : <EyeOff size={14} />}
          </button>
        </Tip>
      </div>
      <div className="cpanel__filters">
        <div className="segmented cpanel__status" role="group" aria-label="Status">
          {(["open", "resolved", "all"] as StatusFilter[]).map((s) => (
            <button key={s} type="button" aria-pressed={filter.status === s} onClick={() => patch({ status: s })}>
              {s === "open" ? "Open" : s === "resolved" ? "Resolved" : "All"}<span className="cpanel__n tnum">{s === "open" ? counts.open : s === "resolved" ? counts.resolved : counts.all}</span>
            </button>
          ))}
        </div>
        <div className="cpanel__chips" role="group" aria-label="Type">
          {KINDS.map((k) => (
            <button key={k.id} type="button" className="chip" aria-pressed={filter.kind === k.id} onClick={() => patch({ kind: k.id })}>
              {k.id !== "all" && <KindIcon kind={k.id} size={12} />}{k.label}{k.id !== "all" && <span className="tnum chip__n">{kindCounts[k.id]}</span>}
            </button>
          ))}
          <Tip label="Only threads I started or replied to">
            <button type="button" className="chip" aria-pressed={filter.mine} onClick={() => patch({ mine: !filter.mine })}><UserRound size={12} />Mine</button>
          </Tip>
        </div>
      </div>

      <div className="cpanel__list">
        {threads.length === 0 ? (
          <div className="cpanel__empty">
            <p className="cpanel__empty-title">No comments yet</p>
            <p>Select text and press <Kbd keys="Alt-m" /> to comment, <Kbd keys="Alt-Shift-s" /> to suggest an edit, or <Kbd keys="Alt" />-click a line number to drop a pin.</p>
          </div>
        ) : groups.length === 0 ? (
          <p className="cpanel__none">Nothing matches these filters.</p>
        ) : groups.map((g) => (
          <section key={g.file} className="cpanel__group">
            <h3 className="cpanel__file" title={g.file}><FileIcon path={g.file} /><span className="cpanel__fname">{basename(g.file)}</span><span className="cpanel__fdir">{g.file.includes("/") ? g.file.slice(0, g.file.lastIndexOf("/")) : ""}</span><span className="badge tnum">{g.threads.length}</span></h3>
            <ul className="cpanel__threads">
              {g.threads.map((t) => <ThreadRow key={t.id} t={t} onOpen={() => void revealThread(session.doc, t)} />)}
            </ul>
          </section>
        ))}
      </div>
    </section>
  );
}

function ThreadRow({ t, onOpen }: { t: ThreadEntry; onOpen(): void }) {
  const first = t.messages[0];
  const replies = Math.max(0, t.messages.length - 1);
  const orphaned = isOrphaned(t);
  const open = isOpen(t);
  const status = t.suggestion && t.suggestion.status !== "open" ? (t.suggestion.status === "accepted" ? "Accepted" : "Rejected") : t.resolved ? "Resolved" : null;
  return (
    <li>
      <button type="button" className={`crow${open ? "" : " is-closed"}`} style={{ ["--tc" as string]: t.author?.color ?? "var(--accent)" }} onClick={onOpen}>
        <span className="crow__top">
          {t.author && <Avatar identity={t.author} size={18} />}
          <span className="crow__name">{t.author?.name ?? "Someone"}</span>{t.author?.guest && <span className="badge" title="Joined with a link, without an account">guest</span>}
          <span className="crow__kind" aria-label={t.kind}><KindIcon kind={t.kind} size={12} /></span>
          <time className="crow__time" title={absoluteTime(t.createdAt)}>{relativeTime(t.createdAt)}</time>
        </span>
        {t.kind !== "pin" && t.anchor.quote && (
          <span className={`crow__quote${orphaned ? " is-orphaned" : ""}`}>
            {t.kind === "suggestion" ? <><del>{t.anchor.quote}</del> <ins>{t.suggestion?.replacement || "∅"}</ins></> : t.anchor.quote}
          </span>
        )}
        {first && <span className="crow__text">{plainText(first.text)}</span>}
        {(replies > 0 || orphaned || status) && (
          <span className="crow__foot">
            {replies > 0 && <span>{replies} {replies === 1 ? "reply" : "replies"}</span>}
            {orphaned && <span className="badge badge--warn" title="The text this thread was attached to was deleted">Orphaned</span>}
            {status && <span className="badge">{status}</span>}
          </span>
        )}
      </button>
    </li>
  );
}

/** Number of open threads, for the sidebar tab badge. */
export function OpenThreadCount({ session }: { session: CollabSession }) {
  const threads = useThreads(session.doc);
  const n = threads.filter(isOpen).length;
  return n > 0 ? <span className="badge badge--accent tnum sidebar__badge" aria-label={`${n} open`}>{n}</span> : null;
}
