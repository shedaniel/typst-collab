import { useEffect, useRef, useState } from "react";
import { Dices, Globe, Pencil } from "lucide-react";
import { AVATAR_ICONS, IDENTITY_COLORS } from "@typst-collab/shared";
import { Avatar } from "~/ui/Avatar";
import { Popover } from "~/ui/Popover";
import { Tip } from "~/ui/Tooltip";
import { NAME_MAX, useIdentity } from "~/lib/identity";
import { AccountMenu } from "~/features/auth/AccountMenu";
import { useAuth } from "~/lib/auth";
import { formatIp } from "~/lib/ip";
import { AGENT_ICON } from "@typst-collab/shared";

/** Profile popover: rename, re-roll icon/colour, and shows the IP collaborators see. */
/** Local random identity (`none` mode) or the account menu (accounts mode). */
export function IdentityMenu(props: { size?: number; takenNames?: string[] }) {
  const signedIn = useAuth((s) => s.mode === "accounts" && !!s.me);
  return signedIn ? <AccountMenu size={props.size} /> : <LocalIdentityMenu {...props} />;
}

function LocalIdentityMenu({ size = 28, takenNames = [] }: { size?: number; takenNames?: string[] }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const { identity, setName, setIcon, setColor, reroll } = useIdentity();
  const ip = formatIp(identity.ip, true);

  return (
    <>
      <Tip label={`You are ${identity.name}`}>
        <button ref={ref} type="button" className="identity-btn" aria-haspopup="dialog" aria-expanded={open} aria-label={`Profile: ${identity.name}`} onClick={() => setOpen((o) => !o)}>
          <Avatar identity={identity} size={size} live />
        </button>
      </Tip>
      <Popover open={open} onClose={() => setOpen(false)} anchor={ref} placement="bottom-end" label="Your profile" className="identity-pop">
        <div className="identity-pop__head">
          <Avatar identity={identity} size={52} live />
          <div className="identity-pop__who">
            <NameField name={identity.name} taken={takenNames} onCommit={setName} />
            <div className="identity-pop__ip" title="The address collaborators see next to your name">
              <Globe size={12} aria-hidden="true" />
              <span className="tnum" title={ip.full || undefined}>{ip.text}{ip.hint && <em className="pcard__hint"> · {ip.hint}</em>}</span>
            </div>
          </div>
          <Tip label="Surprise me" side="top">
            <button type="button" className="icon-btn" aria-label="Randomize name, icon and colour" onClick={() => reroll("all", takenNames)}><Dices size={16} /></button>
          </Tip>
        </div>
        <div className="identity-pop__section">
          <div className="identity-pop__label">Avatar</div>
          <div className="identity-pop__icons" role="radiogroup" aria-label="Avatar icon">
            {AVATAR_ICONS.map((ic) => (
              <button key={ic} type="button" role="radio" aria-checked={identity.icon === ic} aria-label={ic} className="identity-pop__icon" onClick={() => setIcon(ic)}>
                <Avatar identity={{ ...identity, icon: ic }} size={26} />
              </button>
            ))}
          </div>
        </div>
        <div className="identity-pop__section">
          <div className="identity-pop__label">Colour</div>
          <div className="identity-pop__swatches" role="radiogroup" aria-label="Colour">
            {IDENTITY_COLORS.map((c) => (
              <button key={c} type="button" role="radio" aria-checked={identity.color === c} aria-label={c} className="identity-pop__swatch" style={{ background: c }} onClick={() => setColor(c)} />
            ))}
          </div>
        </div>
        <div className="identity-pop__agent"><Avatar identity={{ name: "agent", icon: AGENT_ICON, color: "#475569" }} size={22} /><span>AI agents get this icon and a “(agent)” suffix. It is not selectable.</span></div>
        <p className="identity-pop__note">No account needed. This identity lives in this browser and is shown to people in the same project, together with your IP address.</p>
      </Popover>
    </>
  );
}

/** Commit this long after typing stops. */
const COMMIT_DELAY_MS = 600;

/**
 * The display-name field. It keeps a local draft and never remounts: the name is committed on Enter, blur, and shortly
 * after typing stops (not while an IME is composing), never per keystroke. Validation happens on commit: 1 to 32
 * characters, trimmed, and a hint (not a re-roll) when someone in the project already has that name.
 */
export function NameField({ name, taken, onCommit }: { name: string; taken: string[]; onCommit(name: string): void }) {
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
  const schedule = () => { window.clearTimeout(timer.current); timer.current = window.setTimeout(() => commit(), COMMIT_DELAY_MS); };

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
