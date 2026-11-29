import { useCallback, useEffect, useReducer } from "react";
import type * as Y from "yjs";
import { Popover } from "~/ui/Popover";
import { editorBridge } from "~/features/editor/bridge";
import { useWorkspace } from "~/features/workspace/store";
import { threadActions, useThreads } from "./actions";
import { anchorRange, editorUndoManager } from "./extension";
import { useCommentUi } from "./store";
import { Composer } from "./Composer";
import { ThreadView } from "./ThreadView";

/** The floating thread / composer card, hung under its anchor in the editor and kept there while scrolling. */
export function ThreadPopover({ doc }: { doc: Y.Doc }) {
  const popover = useCommentUi((s) => s.popover);
  const threads = useThreads(doc);
  const active = useWorkspace((s) => s.active);
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const close = useCallback(() => useCommentUi.getState().set({ popover: null }), []);

  useEffect(() => { if (popover && popover.path !== active) close(); }, [active]); // eslint-disable-line react-hooks/exhaustive-deps
  const view = popover && editorBridge.path === popover.path ? editorBridge.view : null;
  useEffect(() => {
    if (!view) return;
    view.scrollDOM.addEventListener("scroll", rerender, { passive: true });
    return () => view.scrollDOM.removeEventListener("scroll", rerender);
  }, [view]);

  const thread = popover?.type === "thread" ? threads.find((t) => t.id === popover.id) ?? null : null;
  useEffect(() => { if (popover?.type === "thread" && !thread) close(); }, [popover, thread, close]);
  if (!popover || !view || (popover.type === "thread" && !thread)) return null;

  const range = anchorRange(view, popover.type === "thread" ? popover.id : null) ?? { from: popover.type === "thread" ? popover.pos : popover.from, to: 0 };
  const pos = Math.min(range.from, view.state.doc.length);
  const c = view.coordsAtPos(pos);
  const box = view.scrollDOM.getBoundingClientRect();
  const y = c ? Math.max(box.top, Math.min(c.bottom + 6, box.bottom - 40)) : box.top + 40;
  const point = { x: c ? c.left - 14 : box.left + 40, y };

  return (
    <Popover open onClose={close} point={point} className="thread-pop" label={popover.type === "thread" ? "Comment thread" : "New comment"}>
      {popover.type === "compose" ? (
        <Composer key={`${popover.kind}:${popover.from}`} doc={doc} req={popover} onDone={(id) => { close(); if (id) view.focus(); }} />
      ) : thread && (
        <ThreadView
          key={thread.id} doc={doc} thread={thread} focusReply={popover.focusReply} onClose={close}
          line={view.state.doc.lineAt(pos).number}
          onAccept={() => { if (threadActions.accept(doc, thread.id, editorUndoManager(view))) { close(); view.focus(); } }}
        />
      )}
    </Popover>
  );
}
