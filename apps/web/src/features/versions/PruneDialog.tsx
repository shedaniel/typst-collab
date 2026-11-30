import { useEffect, useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import { Dialog } from "~/ui/Dialog";
import { confirmDialog } from "~/ui/confirm";
import { toast } from "~/lib/toasts";
import { errorMessage } from "~/lib/api";
import { formatBytes } from "~/lib/time";
import { versionApi, type PruneResult } from "~/features/auth/authApi";
import { refreshUsage } from "~/features/auth/usage";
import { refreshAccess } from "~/features/auth/access";
import { authApi } from "~/features/auth/authApi";
import { defaultPruneForm, parsePrune, pruneSummary, type PruneForm } from "./prune";

/** Delete old versions to free space: keep the newest N and everything younger than D days. A dry run shows the effect first. */
export function PruneDialog({ open, onClose, projectId, onDone }: { open: boolean; onClose(): void; projectId: string; onDone(): void }) {
  const [form, setForm] = useState<PruneForm>(defaultPruneForm());
  const [plan, setPlan] = useState<PruneResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  useEffect(() => { if (open) { setForm(defaultPruneForm()); setPlan(null); setError(null); } }, [open]);
  // the dry run follows the form (after a short pause)
  useEffect(() => {
    if (!open) return;
    const p = parsePrune(form);
    if (!p.ok) { setPlan(null); setError(p.error); return; }
    setError(null);
    const mine = ++seq.current;
    const t = window.setTimeout(() => { versionApi.prune(projectId, { keepLast: p.keepLast, olderThanDays: p.olderThanDays, dryRun: true }).then((r) => { if (seq.current === mine) setPlan(r); }, (e) => { if (seq.current === mine) { setPlan(null); setError(errorMessage(e)); } }); }, 300);
    return () => window.clearTimeout(t);
  }, [open, form, projectId]);

  const run = async () => {
    const p = parsePrune(form); if (!p.ok || !plan) return;
    const ok = await confirmDialog({ title: `Delete ${plan.removed.toLocaleString("en")} ${plan.removed === 1 ? "version" : "versions"}?`, message: "They cannot be restored. Files that only these versions contain are removed from storage.", confirmLabel: "Delete versions", danger: true });
    if (!ok) return;
    setBusy(true);
    try {
      const r = await versionApi.prune(projectId, { keepLast: p.keepLast, olderThanDays: p.olderThanDays });
      toast.success(r.removed ? `Removed ${r.removed.toLocaleString("en")} ${r.removed === 1 ? "version" : "versions"}` : "Nothing to remove", r.freedBytes > 0 ? `Freed ${formatBytes(r.freedBytes)}.` : undefined);
      void refreshUsage(true); void refreshAccess(authApi.access, true);
      onDone(); onClose();
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  };
  const set = (k: keyof PruneForm) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));
  return (
    <Dialog open={open} onClose={onClose} title="Prune old versions" width={480} description="Free space by deleting saved versions you no longer need. The current document is never touched."
      footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn btn--danger" disabled={busy || !plan || plan.removed === 0} onClick={() => void run()}><Trash2 size={14} />{busy ? "Deleting…" : plan?.removed ? `Delete ${plan.removed.toLocaleString("en")}` : "Delete"}</button></>}>
      <div className="acct__form" style={{ maxWidth: "none" }}>
        <div className="field"><label className="field__label" htmlFor="pr-keep">Always keep the newest</label><div className="lim__input"><input id="pr-keep" className="input tnum" inputMode="numeric" value={form.keepLast} onChange={set("keepLast")} /><span className="lim__unit">versions</span></div></div>
        <div className="field"><label className="field__label" htmlFor="pr-days">Delete the rest if older than</label><div className="lim__input"><input id="pr-days" className="input tnum" inputMode="numeric" value={form.olderThanDays} onChange={set("olderThanDays")} /><span className="lim__unit">days</span></div></div>
        {error && <p className="field__error" role="alert">{error}</p>}
        {plan && !error && <p className="acct__note" role="status">{pruneSummary(plan)}</p>}
        <p className="acct__note">Versions less than a minute old, and an AI agent’s restore points younger than 7 days, are never deleted.</p>
      </div>
    </Dialog>
  );
}
