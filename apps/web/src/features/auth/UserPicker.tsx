import { useEffect, useId, useRef, useState } from "react";
import { X } from "lucide-react";
import type { UserRef } from "@typst-collab/shared";
import { Avatar } from "~/ui/Avatar";
import { authApi } from "./authApi";

const asIdentity = (u: UserRef) => ({ name: u.displayName, icon: u.icon, color: u.color });

/**
 * Find an account by name or username (`GET /api/users/lookup`, after two characters, once typing pauses). Picking a result calls
 * `onPick`; typing again forgets it. `exclude` hides accounts that make no sense (the current owner, existing members).
 */
export function UserPicker({ id, label, picked, onPick, exclude = [], placeholder = "Name or username", autoFocus }: { id: string; label: string; picked: UserRef | null; onPick(u: UserRef | null): void; exclude?: string[]; placeholder?: string; autoFocus?: boolean }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<UserRef[]>([]);
  const listId = useId();
  const seq = useRef(0);
  useEffect(() => {
    const term = q.trim();
    if (picked || term.length < 2) { setHits([]); return; }
    const mine = ++seq.current;
    const t = window.setTimeout(() => {
      authApi.lookup(term).then((r) => { if (seq.current === mine) setHits(r.filter((u) => !exclude.includes(u.id))); }, () => { if (seq.current === mine) setHits([]); });
    }, 200);
    return () => window.clearTimeout(t);
  }, [q, picked, exclude.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="field share__grow">
      <label className="field__label" htmlFor={id}>{label}</label>
      <div className="share__combo">
        <input
          id={id} className="input" value={picked ? picked.displayName : q} autoComplete="off" spellCheck={false} autoCapitalize="off" placeholder={placeholder} autoFocus={autoFocus}
          role="combobox" aria-expanded={hits.length > 0} aria-controls={listId} aria-autocomplete="list"
          onChange={(e) => { onPick(null); setQ(e.target.value); }}
        />
        {picked && <button type="button" className="icon-btn icon-btn--sm share__clear" aria-label="Clear" onClick={() => { onPick(null); setQ(""); }}><X size={13} /></button>}
        {hits.length > 0 && (
          <ul className="share__hits" id={listId} role="listbox" aria-label="Matching accounts">
            {hits.map((u) => (
              <li key={u.id} role="option" aria-selected={false}>
                <button type="button" onClick={() => { onPick(u); setQ(u.username); setHits([]); }}>
                  <Avatar identity={asIdentity(u)} size={22} live /><span><b>{u.displayName}</b><small>@{u.username}</small></span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
