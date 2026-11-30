import { useEffect, useState, type FormEvent } from "react";
import { HardDrive } from "lucide-react";
import type { AdminUser } from "@typst-collab/shared";
import { Dialog } from "~/ui/Dialog";
import { toast } from "~/lib/toasts";
import { errorMessage } from "~/lib/api";
import { adminApi } from "./authApi";
import { quotaModeOf, quotaValue, type QuotaMode } from "./quota";
import { UsageMeter } from "./UsageMeter";

function Choice({ idp, label, unit, mode, raw, setMode, setRaw, effective, current }: { idp: string; label: string; unit: string; mode: QuotaMode; raw: string; setMode(m: QuotaMode): void; setRaw(s: string): void; effective: string; current: string }) {
  return (
    <fieldset className="quota__fs">
      <legend className="field__label">{label}</legend>
      {([["default", `Instance default (${effective})`], ["unlimited", "Unlimited"], ["custom", "Custom"]] as const).map(([m, text]) => (
        <label key={m} className="set__opt"><input type="radio" name={idp} checked={mode === m} onChange={() => setMode(m)} /><span><b>{text}</b></span></label>
      ))}
      {mode === "custom" && (
        <div className="quota__num"><input className="input" inputMode="numeric" aria-label={`${label}, ${unit}`} value={raw} onChange={(e) => setRaw(e.target.value)} /><span className="acct__note">{unit}</span></div>
      )}
      <p className="acct__note">Now: {current}</p>
    </fieldset>
  );
}

/** One user's overrides. `null` follows the instance default, `0` means unlimited: both are spelled out as choices. */
export function QuotaDialog({ user, defaults, onClose, onSaved }: { user: AdminUser | null; defaults: { storageMb: number; projects: number } | null; onClose(): void; onSaved(): void }) {
  const [sMode, setSMode] = useState<QuotaMode>("default"); const [sRaw, setSRaw] = useState("");
  const [pMode, setPMode] = useState<QuotaMode>("default"); const [pRaw, setPRaw] = useState("");
  const [error, setError] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!user) return;
    setSMode(quotaModeOf(user.storageQuotaMb)); setSRaw(user.storageQuotaMb ? String(user.storageQuotaMb) : "");
    setPMode(quotaModeOf(user.maxProjects)); setPRaw(user.maxProjects ? String(user.maxProjects) : "");
    setError(null); setBusy(false);
  }, [user]);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); if (!user) return;
    const s = quotaValue(sMode, sRaw, "Storage"); const p = quotaValue(pMode, pRaw, "Projects");
    if (!s.ok) { setError(s.error); return; } if (!p.ok) { setError(p.error); return; }
    setBusy(true); setError(null);
    try { await adminApi.updateUser(user.id, { storageQuotaMb: s.value, maxProjects: p.value }); toast.success(`Limits of ${user.username} saved`); onSaved(); setBusy(false); }
    catch (x) { setError(errorMessage(x)); setBusy(false); }
  };
  const dflt = (n: number | undefined, unit: string) => (n ? `${n.toLocaleString("en")} ${unit}` : "no limit");
  return (
    <Dialog open={!!user} onClose={onClose} title={`Limits of ${user?.username ?? ""}`} width={500} description="Overrides for this account only. Administrators are never limited."
      footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="submit" form="quota-form" className="btn btn--primary" disabled={busy}><HardDrive size={14} />{busy ? "Saving…" : "Save limits"}</button></>}>
      {user && (
        <form id="quota-form" className="quota" onSubmit={(e) => void submit(e)} noValidate>
          <UsageMeter used={user.usedBytes} limit={user.effectiveStorageBytes} label={`Storage of ${user.username}`} />
          <Choice idp="q-storage" label="Storage" unit="MB" mode={sMode} raw={sRaw} setMode={setSMode} setRaw={setSRaw} effective={dflt(defaults?.storageMb, "MB")} current={user.effectiveStorageBytes ? `${Math.round(user.effectiveStorageBytes / 1048576).toLocaleString("en")} MB` : "unlimited"} />
          <Choice idp="q-projects" label="Projects" unit="projects" mode={pMode} raw={pRaw} setMode={setPMode} setRaw={setPRaw} effective={dflt(defaults?.projects, "projects")} current={user.effectiveMaxProjects ? `${user.effectiveMaxProjects} (${user.projectCount} owned)` : `unlimited (${user.projectCount} owned)`} />
          {error && <p className="field__error" role="alert">{error}</p>}
        </form>
      )}
    </Dialog>
  );
}
