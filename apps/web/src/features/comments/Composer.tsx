import { useState } from "react";
import { X } from "lucide-react";
import type * as Y from "yjs";
import { Tip } from "~/ui/Tooltip";
import { formatShortcut } from "~/lib/platform";
import { editorBridge } from "~/features/editor/bridge";
import { threadActions } from "./actions";
import { anchorRange } from "./extension";
import { GrowingText, KindIcon } from "./ThreadView";
import type { CommentPopover } from "./store";

type Compose = Extract<CommentPopover, { type: "compose" }>;

const TITLE = { comment: "New comment", suggestion: "Suggest an edit", pin: "Drop a pin" } as const;

export function Composer({ doc, req, onDone }: { doc: Y.Doc; req: Compose; onDone(createdId: string | null): void }) {
  const [text, setText] = useState("");
  const [replacement, setReplacement] = useState(req.quote);
  const needsText = req.kind === "comment";
  const changed = req.kind !== "suggestion" || replacement !== req.quote;
  const ready = (!needsText || text.trim().length > 0) && changed;

  const submit = () => {
    if (!ready) return;
    const view = editorBridge.path === req.path ? editorBridge.view : null;
    const live = view ? anchorRange(view, null) : null; // follows edits made while composing
    const from = live?.from ?? req.from, to = req.kind === "pin" ? from : live?.to ?? req.to;
    const id = threadActions.create(doc, { kind: req.kind, file: req.path, from, to, text, replacement: req.kind === "suggestion" ? replacement : undefined });
    onDone(id);
  };
  const onKey = (e: React.KeyboardEvent) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); } };

  return (
    <div className="thread thread--compose" onKeyDown={onKey}>
      <header className="thread__head">
        <span className="thread__kind"><KindIcon kind={req.kind} />{TITLE[req.kind]}</span>
        <span className="thread__spacer" />
        <Tip label="Cancel" shortcut="Escape"><button type="button" className="icon-btn icon-btn--sm" aria-label="Cancel" onClick={() => onDone(null)}><X size={15} /></button></Tip>
      </header>
      {req.kind === "comment" && req.quote && <blockquote className="thread__quote">{req.quote}</blockquote>}
      {req.kind === "suggestion" && (
        <label className="thread__field">
          <span className="thread__label">Replace <del className="thread__old">{req.quote.length > 60 ? `${req.quote.slice(0, 60)}…` : req.quote || "∅"}</del> with</span>
          <GrowingText className="thread__input--mono" value={replacement} onChange={(e) => setReplacement(e.target.value)} autoFocusEnd aria-label="Replacement text" spellCheck={false} placeholder="Leave empty to suggest deleting it" />
        </label>
      )}
      <GrowingText
        value={text} onChange={(e) => setText(e.target.value)} autoFocusEnd={req.kind !== "suggestion"} maxLength={4000} aria-label="Comment"
        placeholder={req.kind === "comment" ? "Add a comment…" : req.kind === "pin" ? "Note for this spot (optional)" : "Why? (optional)"}
      />
      <footer className="thread__foot">
        <span className="tmsg__hint">{formatShortcut("Mod-Enter")} to {req.kind === "pin" ? "drop" : "post"}</span>
        <button type="button" className="btn btn--sm btn--ghost" onClick={() => onDone(null)}>Cancel</button>
        <button type="button" className="btn btn--sm btn--primary" disabled={!ready} onClick={submit}>{req.kind === "pin" ? "Drop pin" : req.kind === "suggestion" ? "Suggest" : "Comment"}</button>
      </footer>
    </div>
  );
}
