import { useState } from "react";
import { AVATAR_ICONS, IDENTITY_COLORS } from "@typst-collab/shared";
import { Avatar } from "~/ui/Avatar";
import { NameField } from "~/ui/NameField";
import { toast } from "~/lib/toasts";
import { ApiError, errorMessage } from "~/lib/api";
import { updateProfile } from "~/lib/auth";

export type ProfilePatch = { displayName?: string; icon?: string; color?: string };

/** Words for a refused profile change. */
export function profileErrorMessage(e: unknown): string {
  if (e instanceof ApiError && e.status === 400) return "That isn’t allowed. Names are 1 to 32 characters; avatars and colours come from the palette.";
  return errorMessage(e);
}

/**
 * Your name, avatar and colour. Presets only: the avatar is one of the shared icons and the colour one of the shared palette
 * (there is no upload and no free colour). Every change is saved at once; the avatars everywhere follow when the server answers.
 */
export function ProfileEditor({ name, icon, color, takenNames = [], onSave = updateProfile }: { name: string; icon: string; color: string; takenNames?: string[]; onSave?(patch: ProfilePatch): Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const save = async (patch: ProfilePatch) => {
    setBusy(true);
    try { await onSave(patch); } catch (e) { toast.error("Couldn’t save your profile", profileErrorMessage(e)); }
    finally { setBusy(false); }
  };
  const id = { name, icon, color };
  return (
    <div className="pedit" aria-busy={busy}>
      <div className="pedit__head">
        <Avatar identity={id} size={52} live />
        <div className="pedit__name"><NameField name={name} taken={takenNames} commitOnPause={false} onCommit={(v) => void save({ displayName: v })} /></div>
      </div>
      <div>
        <div className="identity-pop__label" id="pedit-icons">Avatar</div>
        <div className="identity-pop__icons" role="radiogroup" aria-labelledby="pedit-icons">
          {AVATAR_ICONS.map((ic) => (
            <button key={ic} type="button" role="radio" aria-checked={icon === ic} aria-label={ic} className="identity-pop__icon" onClick={() => { if (icon !== ic) void save({ icon: ic }); }}>
              <Avatar identity={{ ...id, icon: ic }} size={26} live />
            </button>
          ))}
        </div>
      </div>
      <div>
        <div className="identity-pop__label" id="pedit-colors">Colour</div>
        <div className="identity-pop__swatches" role="radiogroup" aria-labelledby="pedit-colors">
          {IDENTITY_COLORS.map((c) => (
            <button key={c} type="button" role="radio" aria-checked={color === c} aria-label={c} className="identity-pop__swatch" style={{ background: c }} onClick={() => { if (color !== c) void save({ color: c }); }} />
          ))}
        </div>
      </div>
    </div>
  );
}
