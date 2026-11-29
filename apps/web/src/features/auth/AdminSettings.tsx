import { useEffect, useState } from "react";
import type { AdminSettings, RegistrationMode } from "@typst-collab/shared";
import { toast } from "~/lib/toasts";
import { errorMessage } from "~/lib/api";
import { refreshConfig } from "~/lib/auth";
import { adminApi } from "./authApi";

export const REGISTRATION_CHOICES: { id: RegistrationMode; label: string; hint: string }[] = [
  { id: "closed", label: "Closed", hint: "Only administrators create accounts. Invites don’t work." },
  { id: "invite", label: "By invite", hint: "People need an invite link to register." },
  { id: "open", label: "Open", hint: "Anyone who can reach this server may create an account." },
];

type Toggle = "usersCanInvite" | "guestEditLinks" | "guestExport";
export const TOGGLES: { id: Toggle; label: string; hint: string }[] = [
  { id: "usersCanInvite", label: "Users can invite", hint: "Everyone with an account may create invite links, not only administrators. Needs registration by invite or open." },
  { id: "guestEditLinks", label: "Editor links without an account", hint: "Owners may create share links that let anonymous guests edit. When off, editor links need sign-in and existing editor guests can only comment." },
  { id: "guestExport", label: "Guests can export", hint: "People using a share link may download the PDF, PNG, SVG or ZIP." },
];

/** `/admin/settings`: the instance's sharing and registration policy. Each change is saved at once and the whole app picks it up. */
export function SettingsPanel() {
  const [s, setS] = useState<AdminSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  useEffect(() => { adminApi.settings().then(setS, (e) => setError(errorMessage(e))); }, []);
  const save = async (patch: Partial<Pick<AdminSettings, "registration" | "usersCanInvite" | "guestEditLinks" | "guestExport">>, key: string) => {
    if (!s) return;
    const before = s;
    setS({ ...s, ...patch }); setSaving(key);
    try { setS(await adminApi.updateSettings(patch)); void refreshConfig(); toast.success("Settings saved"); }
    catch (e) { setS(before); toast.error("Couldn’t save the setting", errorMessage(e)); }
    finally { setSaving(null); }
  };
  return (
    <div className="acct__col" style={{ maxWidth: 760 }}>
      <h1 className="acct__h">Settings</h1>
      {error && <p className="field__error" role="alert">{error}</p>}
      {!s && !error && <p className="acct__note">Loading…</p>}
      {s && (
        <>
          <section className="acct__card" aria-labelledby="set-reg">
            <h2 id="set-reg">Registration</h2>
            <div className="set__radios" role="radiogroup" aria-labelledby="set-reg">
              {REGISTRATION_CHOICES.map((c) => (
                <label key={c.id} className="set__opt">
                  <input type="radio" name="registration" checked={s.registration === c.id} disabled={saving !== null} onChange={() => void save({ registration: c.id }, "registration")} />
                  <span><b>{c.label}</b><small>{c.hint}</small></span>
                </label>
              ))}
            </div>
          </section>
          <section className="acct__card" aria-labelledby="set-share">
            <h2 id="set-share">Sharing</h2>
            <div className="set__list">
              {TOGGLES.map((t) => {
                const off = t.id === "usersCanInvite" && s.registration === "closed";
                return (
                  <label key={t.id} className="set__opt">
                    <input type="checkbox" role="switch" checked={s[t.id] && !off} disabled={off || saving !== null} onChange={(e) => void save({ [t.id]: e.target.checked }, t.id)} />
                    <span><b>{t.label}</b><small>{off ? "Switch registration to by invite or open first." : t.hint}</small></span>
                  </label>
                );
              })}
            </div>
            <p className="acct__note">Each project can have at most {s.maxLinksPerProject} active share links. This limit is set in the server configuration.</p>
          </section>
        </>
      )}
    </div>
  );
}
