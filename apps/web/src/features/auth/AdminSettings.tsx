import { useEffect, useMemo, useState, type FormEvent } from "react";
import type { AdminSettings, AdminSettingsInfo, RegistrationMode } from "@typst-collab/shared";
import { Check, Info } from "lucide-react";
import { Tip } from "~/ui/Tooltip";
import { toast } from "~/lib/toasts";
import { errorMessage } from "~/lib/api";
import { refreshConfig } from "~/lib/auth";
import { adminApi } from "./authApi";
import { LIMIT_FIELDS, parseLimits } from "./quota";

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

const limitsOf = (s: AdminSettingsInfo) => Object.fromEntries(LIMIT_FIELDS.flatMap((g) => g.fields.map((f) => [f.key, s[f.key]]))) as Record<string, number>;

/** The nine instance limits as one form: whole numbers, `0` = unlimited, one Save with its own feedback. */
function LimitsCard({ settings, onSaved }: { settings: AdminSettingsInfo; onSaved(s: AdminSettingsInfo): void }) {
  const current = useMemo(() => limitsOf(settings), [settings]);
  const [form, setForm] = useState<Record<string, string>>(() => Object.fromEntries(Object.entries(current).map(([k, v]) => [k, String(v)])));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false); const [saved, setSaved] = useState(false);
  useEffect(() => { setForm(Object.fromEntries(Object.entries(current).map(([k, v]) => [k, String(v)]))); }, [current]);
  const defOf = (f: { key: string; def: number }) => (settings.defaults as unknown as Record<string, number> | undefined)?.[f.key] ?? f.def; // the server's configured default, else the documented one
  const reset = async (key: string, value: number) => {
    setBusy(true);
    try { onSaved(await adminApi.updateSettings({ [key]: value })); toast.success("Back to the default"); }
    catch (x) { toast.error("Couldn’t reset it", errorMessage(x)); }
    finally { setBusy(false); }
  };
  const { patch } = parseLimits(form, current);
  const dirty = Object.keys(patch).length > 0 || LIMIT_FIELDS.some((g) => g.fields.some((f) => form[f.key] !== String(current[f.key])));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const r = parseLimits(form, current);
    setErrors(r.errors);
    if (Object.keys(r.errors).length) return;
    if (Object.keys(r.patch).length === 0) return;
    setBusy(true); setSaved(false);
    try { onSaved(await adminApi.updateSettings(r.patch)); setSaved(true); toast.success("Limits saved", `${Object.keys(r.patch).length} changed.`); window.setTimeout(() => setSaved(false), 3000); }
    catch (x) { toast.error("Couldn’t save the limits", errorMessage(x)); }
    finally { setBusy(false); }
  };
  return (
    <form className="acct__card" aria-labelledby="set-limits" onSubmit={(e) => void submit(e)} noValidate>
      <h2 id="set-limits">Limits</h2>
      <p className="acct__note">Whole numbers. <b>0 means unlimited.</b> Changes apply at once; administrators are never limited. “Default” is what a fresh server starts with.</p>
      {LIMIT_FIELDS.map((g) => (
        <div key={g.group} className="lim__group">
          <h3 className="lim__h">{g.group}</h3>
          {g.fields.map((f) => (
            <div key={f.key} className="lim__row">
              <label className="lim__label" htmlFor={`lim-${f.key}`}>
                <b>{f.label}{settings.overridden?.includes(f.key) && <span className="lim__custom">custom</span>}
                  <Tip label={f.label} desc={f.why} side="right"><span className="lim__info" tabIndex={0} role="img" aria-label={`About ${f.label}: ${f.why}`}><Info size={13} aria-hidden="true" /></span></Tip>
                </b>
                <small>{f.hint}</small>
              </label>
              <div className="lim__input">
                <input id={`lim-${f.key}`} className="input tnum" inputMode="numeric" value={form[f.key] ?? ""} aria-invalid={!!errors[f.key]} aria-describedby={errors[f.key] ? `lim-${f.key}-err` : undefined} onChange={(e) => { setForm({ ...form, [f.key]: e.target.value }); setSaved(false); }} />
                <span className="lim__unit">{f.unit}</span>
                <span className="lim__def tnum">{(form[f.key] ?? "") === "0" ? "unlimited" : `default ${defOf(f) === 0 ? "unlimited" : defOf(f).toLocaleString("en")}`}</span>
                {settings.overridden?.includes(f.key) && <button type="button" className="btn btn--sm btn--ghost" disabled={busy} onClick={() => void reset(f.key, defOf(f))} aria-label={`Reset ${f.label} to its default`}>Reset</button>}
              </div>
              {errors[f.key] && <p className="field__error" id={`lim-${f.key}-err`} role="alert">{errors[f.key]}</p>}
            </div>
          ))}
        </div>
      ))}
      <div className="lim__foot">
        <button type="submit" className="btn btn--primary" disabled={busy || !dirty}>{busy ? "Saving…" : "Save limits"}</button>
        {saved && <span className="lim__ok" role="status"><Check size={14} aria-hidden="true" />Saved</span>}
        {dirty && !busy && <button type="button" className="btn btn--ghost" onClick={() => { setForm(Object.fromEntries(Object.entries(current).map(([k, v]) => [k, String(v)]))); setErrors({}); }}>Discard</button>}
      </div>
    </form>
  );
}

/** `/admin/settings`: the instance's sharing and registration policy. Each change is saved at once and the whole app picks it up. */
export function SettingsPanel() {
  const [s, setS] = useState<AdminSettingsInfo | null>(null);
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
            <h2 id="set-reg">Registration{s.overridden?.includes("registration") && <><span className="lim__custom">custom</span><button type="button" className="btn btn--sm btn--ghost" disabled={saving !== null} onClick={() => void save({ registration: s.defaults.registration }, "registration")}>Reset to {s.defaults.registration}</button></>}</h2>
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
                    <span><b>{t.label}{s.overridden?.includes(t.id) && <span className="lim__custom">custom</span>}</b><small>{off ? "Switch registration to by invite or open first." : t.hint}{s.overridden?.includes(t.id) && <> <button type="button" className="linkish" disabled={saving !== null} onClick={(ev) => { ev.preventDefault(); void save({ [t.id]: s.defaults[t.id] }, t.id); }}>Reset to {s.defaults[t.id] ? "on" : "off"}</button></>}</small></span>
                  </label>
                );
              })}
            </div>
            <p className="acct__note">Each project can have at most {s.maxLinksPerProject} active share links. This limit is set in the server configuration.</p>
          </section>
          <LimitsCard settings={s} onSaved={setS} />
        </>
      )}
    </div>
  );
}
