import { useEffect, useRef, useState } from "react";
import { Pencil } from "lucide-react";
import { NAME_MAX } from "~/lib/identity";

/** Commit this long after typing stops. */
const COMMIT_DELAY_MS = 600;

/**
 * The display-name field. It keeps a local draft and never remounts: the name is committed on Enter, blur, and shortly
 * after typing stops (not while an IME is composing), never per keystroke. Validation happens on commit: 1 to 32
 * characters, trimmed, and a hint (not a re-roll) when someone in the project already has that name.
 */
export function NameField({ name, taken, onCommit, commitOnPause = true }: { name: string; taken: string[]; onCommit(name: string): void; /** Also commit shortly after typing stops (default). Off for names that are saved on the server: only Enter and blur save them. */ commitOnPause?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(name);
  const [conflict, setConflict] = useState<string | null>(null);
  const draftRef = useRef(draft);
  const composing = useRef(false);
  const timer = useRef(0);
  const latest = useRef({ name, taken, onCommit });
  latest.current = { name, taken, onCommit };
  const dirty = draft !== name || conflict != null;

  const setBoth = (v: string) => { draftRef.current = v; setDraft(v); };
  const commit = (force = false) => {
    window.clearTimeout(timer.current);
    const { name: cur, taken: others, onCommit: apply } = latest.current;
    const value = draftRef.current.trim().slice(0, NAME_MAX);
    if (!value || value === cur) { setConflict(null); setBoth(cur); return; }
    if (!force && others.some((n) => n.trim().toLowerCase() === value.toLowerCase())) { setConflict(value); return; }
    setConflict(null);
    apply(value);
    setBoth(value);
  };
  const cancel = () => { window.clearTimeout(timer.current); setConflict(null); setBoth(latest.current.name); };
  const schedule = () => { window.clearTimeout(timer.current); if (commitOnPause) timer.current = window.setTimeout(() => commit(), COMMIT_DELAY_MS); };

  // a name changed from elsewhere (randomize, another tab) shows up, unless the user is in the middle of editing
  useEffect(() => { if (document.activeElement !== input.current) { setConflict(null); setBoth(name); } }, [name]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  return (
    <>
      <label className="identity-pop__name">
        <Pencil size={13} aria-hidden="true" />
        <input
          ref={input} className="identity-pop__input" value={draft} maxLength={NAME_MAX} aria-label="Display name" spellCheck={false}
          aria-invalid={conflict != null} data-escape-own={dirty ? "" : undefined}
          onChange={(e) => { setBoth(e.target.value); setConflict(null); if (!composing.current) schedule(); }}
          onCompositionStart={() => { composing.current = true; window.clearTimeout(timer.current); }}
          onCompositionEnd={(e) => { composing.current = false; setBoth((e.target as HTMLInputElement).value); schedule(); }}
          onBlur={() => commit()}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") { e.preventDefault(); commit(); }
            else if (e.key === "Escape" && dirty) { e.preventDefault(); cancel(); }
          }}
        />
      </label>
      {conflict && (
        <div className="identity-pop__hint" role="status">
          Someone in this project is already called “{conflict}”.{" "}
          <button type="button" className="linkish" onClick={() => commit(true)}>Keep anyway</button>
        </div>
      )}
    </>
  );
}
