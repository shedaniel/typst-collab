import { useEffect, useRef, useState } from "react";
import { Check, MapPin, MessageSquare, MoreHorizontal, Pencil, RotateCcw, SquarePen, Trash2, X } from "lucide-react";
import type * as Y from "yjs";
import type { ThreadMessage } from "@typst-collab/shared";
import { Avatar } from "~/ui/Avatar";
import { Tip } from "~/ui/Tooltip";
import { Menu, useMenu } from "~/ui/Menu";
import { confirmDialog } from "~/ui/confirm";
import { useCan } from "~/features/auth/access";
import { isMine } from "~/features/auth/ownership";
import { useCommentUi } from "./store";
import { isAccounts } from "~/lib/auth";
import { useIdentity } from "~/lib/identity";
import { absoluteTime, relativeTime } from "~/lib/time";
import { formatShortcut } from "~/lib/platform";
import { threadActions } from "./actions";
import { isOpen, isOrphaned, type ThreadEntry } from "./model";
import { Markdown } from "./Markdown";

export const KIND_LABEL = { comment: "Comment", suggestion: "Suggestion", pin: "Pin" } as const;
export const KindIcon = ({ kind, size = 13 }: { kind: ThreadEntry["kind"]; size?: number }) =>
  kind === "pin" ? <MapPin size={size} /> : kind === "suggestion" ? <SquarePen size={size} /> : <MessageSquare size={size} />;

const submitKey = (e: React.KeyboardEvent, run: () => void) => {
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); run(); }
};

/** Auto-growing textarea used by replies, edits and the composer. */
export function GrowingText(props: React.TextareaHTMLAttributes<HTMLTextAreaElement> & { autoFocusEnd?: boolean }) {
  const { autoFocusEnd, ...rest } = props;
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [props.value]);
  useEffect(() => {
    if (!autoFocusEnd) return;
    // the popover is laid out (and made visible) a frame after mount; hidden elements cannot take focus
    const raf = requestAnimationFrame(() => {
      const el = ref.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      el.setSelectionRange(el.value.length, el.value.length);
    });
    return () => cancelAnimationFrame(raf);
  }, [autoFocusEnd]);
  return <textarea ref={ref} rows={1} {...rest} className={`thread__input ${rest.className ?? ""}`} />;
}

interface Props {
  doc: Y.Doc;
  thread: ThreadEntry;
  focusReply?: boolean;
  onClose(): void;
  /** Accept with the editor's undo manager when the file is open. */
  onAccept(): void;
  line?: number;
}

export function ThreadView({ doc, thread: t, focusReply, onClose, onAccept, line }: Props) {
  const myName = useIdentity((s) => s.identity.name);
  const can = useCan();
  const [reply, setReply] = useState("");
  const more = useMenu();
  const open = isOpen(t);
  const mine = isMine(t.author, myName);
  // accounts mode: your own thread while nobody else replied, or any thread for owners and admins; none mode: your own, as before
  const canDeleteThread = isAccounts() ? can.canComment && (can.canManage || (mine && t.messages.every((m) => isMine(m.author, myName)))) : mine && can.canEdit;
  const orphaned = isOrphaned(t);
  const sugg = t.kind === "suggestion" ? t.suggestion : undefined;

  const send = () => {
    if (!reply.trim()) return;
    threadActions.reply(doc, t.id, reply);
    setReply("");
  };
  const remove = async () => {
    const ok = await confirmDialog({ title: "Delete this thread?", message: "The thread and all its replies are removed for everyone.", confirmLabel: "Delete", danger: true });
    if (ok) { threadActions.remove(doc, t.id); onClose(); }
  };

  const status = orphaned ? "Text deleted" : sugg && sugg.status !== "open" ? (sugg.status === "accepted" ? "Accepted" : "Rejected") : t.resolved ? "Resolved" : null;

  return (
    <div className="thread" style={{ ["--tc" as string]: t.author?.color ?? "var(--accent)" }}>
      <header className="thread__head">
        <span className="thread__kind"><KindIcon kind={t.kind} />{KIND_LABEL[t.kind]}</span>
        {line != null && <span className="thread__where tnum">line {line}</span>}
        {status && <span className={`badge${orphaned ? " badge--warn" : sugg?.status === "accepted" ? " badge--accent" : ""}`}>{status}</span>}
        <span className="thread__spacer" />
        {!(sugg && sugg.status !== "open") && (can.canEdit || (can.canComment && mine)) && (
          <Tip label={t.resolved ? "Reopen" : "Resolve"} side="bottom">
            <button type="button" className="icon-btn icon-btn--sm" aria-label={t.resolved ? "Reopen thread" : "Resolve thread"} onClick={() => { threadActions.resolve(doc, t.id, !t.resolved); if (!t.resolved) onClose(); }}>
              {t.resolved ? <RotateCcw size={14} /> : <Check size={15} />}
            </button>
          </Tip>
        )}
        {canDeleteThread && (
          <>
            <Tip label="More"><button ref={more.ref} type="button" className="icon-btn icon-btn--sm" aria-label="More actions" aria-haspopup="menu" onClick={more.toggle}><MoreHorizontal size={15} /></button></Tip>
            <Menu anchor={more.ref} open={more.open} onClose={more.close} placement="bottom-end" items={[{ id: "del", label: "Delete thread", icon: <Trash2 size={14} />, danger: true, onSelect: () => void remove() }]} />
          </>
        )}
        <Tip label="Close" shortcut="Escape"><button type="button" className="icon-btn icon-btn--sm" aria-label="Close" onClick={onClose}><X size={15} /></button></Tip>
      </header>

      {t.kind !== "pin" && t.anchor.quote && !sugg && <blockquote className="thread__quote">{t.anchor.quote}</blockquote>}
      {sugg && (
        <div className="thread__sugg">
          <div className="thread__diff">
            <del>{t.anchor.quote || "∅"}</del>
            <ins>{sugg.replacement || <em>delete</em>}</ins>
          </div>
          {sugg.status === "open" && can.canEdit && (
            <div className="thread__sugg-actions">
              <Tip label="Apply this change" desc="Undo with the editor’s undo"><button type="button" className="btn btn--sm btn--primary" disabled={orphaned} onClick={onAccept}><Check size={14} /> Accept</button></Tip>
              <button type="button" className="btn btn--sm" onClick={() => { threadActions.reject(doc, t.id); onClose(); }}>Reject</button>
            </div>
          )}
        </div>
      )}

      <ol className="thread__msgs">
        {t.messages.map((m, i) => {
          const own = isMine(m.author, myName) && can.canComment;
          return <Message key={m.id} doc={doc} threadId={t.id} m={m} mine={own} onDelete={isAccounts() && can.canComment && (own || can.canManage) ? () => void removeMessage(t, m, i === 0 && t.kind === "comment", onClose) : undefined} />;
        })}
        {t.messages.length === 0 && <li className="thread__empty">No messages yet.</li>}
      </ol>

      {can.canComment ? <div className="thread__reply">
        <GrowingText
          value={reply} onChange={(e) => setReply(e.target.value)} onKeyDown={(e) => submitKey(e, send)} autoFocusEnd={focusReply}
          placeholder={t.messages.length ? "Reply…" : "Add a note…"} aria-label="Reply" maxLength={4000} data-keep-focus
        />
        <Tip label="Send" shortcut="Mod-Enter"><button type="button" className="btn btn--sm btn--primary" disabled={!reply.trim()} onClick={send}>Reply</button></Tip>
      </div> : <p className="thread__empty">View only: you can read this thread but not reply.</p>}
    </div>
  );
}

async function removeMessage(t: ThreadEntry, m: ThreadMessage, isRoot: boolean, onClose: () => void) {
  const card = useCommentUi.getState().popover; // the confirm dialog counts as an outside click and closes the card
  const ok = await confirmDialog({
    title: isRoot ? "Delete this comment?" : "Delete this message?",
    message: isRoot ? "This is the first message of the thread, so the whole thread and its replies are removed for everyone." : "The message is removed for everyone.",
    confirmLabel: "Delete", danger: true,
  });
  if (!ok) return;
  await threadActions.removeMessage(t.id, m.id);
  if (isRoot) onClose();
  else if (card?.type === "thread" && !useCommentUi.getState().popover) useCommentUi.getState().set({ popover: card }); // a reply went: keep the thread open
}

function Message({ doc, threadId, m, mine, onDelete }: { doc: Y.Doc; threadId: string; m: ThreadMessage; mine: boolean; onDelete?: () => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(m.text);
  const save = () => { if (draft.trim() && draft.trim() !== m.text) threadActions.edit(doc, threadId, m.id, draft); setEditing(false); };
  return (
    <li className="tmsg">
      <Avatar identity={m.author ?? { name: "?", icon: "otter", color: "#888" }} size={22} />
      <div className="tmsg__main">
        <div className="tmsg__meta">
          <span className="tmsg__name">{m.author?.name ?? "Someone"}</span>
          {m.author?.kind === "agent" && <span className="badge">agent</span>}
          {m.author?.guest && <span className="badge" title="Joined with a link, without an account">guest</span>}
          <time className="tmsg__time" dateTime={new Date(m.createdAt).toISOString()} title={absoluteTime(m.createdAt)}>{relativeTime(m.createdAt)}</time>
          {m.editedAt && <span className="tmsg__edited" title={`Edited ${absoluteTime(m.editedAt)}`}>edited</span>}
          {mine && !editing && <Tip label="Edit message"><button type="button" className="icon-btn icon-btn--sm tmsg__edit" aria-label="Edit message" onClick={() => { setDraft(m.text); setEditing(true); }}><Pencil size={12} /></button></Tip>}
          {onDelete && !editing && <Tip label="Delete message"><button type="button" className="icon-btn icon-btn--sm tmsg__edit" aria-label="Delete message" onClick={onDelete}><Trash2 size={12} /></button></Tip>}
        </div>
        {editing ? (
          <div className="tmsg__editor">
            <GrowingText value={draft} onChange={(e) => setDraft(e.target.value)} autoFocusEnd aria-label="Edit message" maxLength={4000}
              onKeyDown={(e) => { submitKey(e, save); if (e.key === "Escape") { e.stopPropagation(); setEditing(false); } }} />
            <div className="tmsg__edit-actions">
              <span className="tmsg__hint">{formatShortcut("Mod-Enter")} to save</span>
              <button type="button" className="btn btn--sm btn--ghost" onClick={() => setEditing(false)}>Cancel</button>
              <button type="button" className="btn btn--sm btn--primary" disabled={!draft.trim()} onClick={save}>Save</button>
            </div>
          </div>
        ) : <p className="tmsg__text"><Markdown text={m.text} /></p>}
      </div>
    </li>
  );
}
