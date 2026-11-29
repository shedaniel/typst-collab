import { useEffect, useRef, useState } from "react";
import { Dices, Globe, Pencil } from "lucide-react";
import { AVATAR_ICONS, IDENTITY_COLORS } from "@typst-collab/shared";
import { Avatar } from "~/ui/Avatar";
import { Popover } from "~/ui/Popover";
import { Tip } from "~/ui/Tooltip";
import { useIdentity } from "~/lib/identity";
import { formatIp } from "~/lib/ip";
import { AGENT_ICON } from "@typst-collab/shared";

/** Profile popover: rename, re-roll icon/colour, and shows the IP collaborators see. */
export function IdentityMenu({ size = 28, takenNames = [] }: { size?: number; takenNames?: string[] }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const { identity, setName, setIcon, setColor, reroll } = useIdentity();
  const [draft, setDraft] = useState(identity.name);
  const ip = formatIp(identity.ip, true);

  useEffect(() => setDraft(identity.name), [identity.name, open]);
  const commit = () => { if (draft.trim() && draft.trim() !== identity.name) setName(draft); else setDraft(identity.name); };

  return (
    <>
      <Tip label={`You are ${identity.name}`}>
        <button ref={ref} type="button" className="identity-btn" aria-haspopup="dialog" aria-expanded={open} aria-label={`Profile: ${identity.name}`} onClick={() => setOpen((o) => !o)}>
          <Avatar identity={identity} size={size} />
        </button>
      </Tip>
      <Popover open={open} onClose={() => setOpen(false)} anchor={ref} placement="bottom-end" label="Your profile" className="identity-pop">
        <div className="identity-pop__head">
          <Avatar identity={identity} size={52} />
          <div className="identity-pop__who">
            <label className="identity-pop__name">
              <Pencil size={13} aria-hidden="true" />
              <input
                className="identity-pop__input" value={draft} maxLength={40} aria-label="Display name" spellCheck={false}
                onChange={(e) => setDraft(e.target.value)} onBlur={commit}
                onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") { setDraft(identity.name); (e.target as HTMLInputElement).blur(); } }}
              />
            </label>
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
