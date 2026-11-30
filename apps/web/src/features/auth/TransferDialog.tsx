import { useEffect, useState } from "react";
import type { UserRef } from "@typst-collab/shared";
import { Dialog } from "~/ui/Dialog";
import { toast } from "~/lib/toasts";
import { useAuth } from "~/lib/auth";
import { adminApi } from "./authApi";
import { UserPicker } from "./UserPicker";
import { ownersLabel, transferMany, type KeepAccess, transferSummary, type TransferOutcome, type TransferTarget } from "./ownership-transfer";

/**
 * Ownership transfer for one project or many (the home and admin lists). `toMe` is the one-click "take ownership": the new owner is the
 * signed-in administrator and nothing has to be looked up. The previous owner can stay on as an editor. The dialog says what changes
 * (who owns it, whose storage pays) before anything is sent, and reports every project's outcome.
 */
export function TransferDialog({ open, onClose, projects, toMe, onDone }: { open: boolean; onClose(): void; projects: TransferTarget[]; toMe?: boolean; onDone(out: TransferOutcome[]): void }) {
  const me = useAuth((s) => s.me?.user);
  const [target, setTarget] = useState<UserRef | null>(null);
  const [keep, setKeep] = useState<KeepAccess>("editor");
  const [busy, setBusy] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (open) { setTarget(null); setKeep("editor"); setBusy(null); setError(null); } }, [open]);

  const many = projects.length > 1;
  const subject = many ? `${projects.length} projects` : `“${projects[0]?.name ?? ""}”`;
  const from = ownersLabel(projects);
  const toId = toMe ? me?.id : target?.id;
  const toName = toMe ? "you" : target?.displayName ?? "";
  const go = async () => {
    if (!toId) return;
    setBusy({ done: 0, total: projects.length }); setError(null);
    const out = await transferMany(projects, toId, keep, (id, body) => adminApi.transferProject(id, body), (done, total) => setBusy({ done, total }));
    const s = transferSummary(out, target?.displayName ?? "", !!toMe);
    if (s.failed) toast.error(s.title, s.detail); else toast.success(s.title);
    setBusy(null);
    if (out.some((o) => o.ok)) { onDone(out); onClose(); } else setError(s.detail ?? s.title);
  };

  return (
    <Dialog open={open} onClose={() => { if (!busy) onClose(); }} width={500} title={toMe ? (many ? `Take ownership of ${projects.length} projects` : "Take ownership") : (many ? `Transfer ${projects.length} projects` : "Transfer ownership")}
      description={toMe ? `You become the owner of ${subject}.` : `Choose who becomes the owner of ${subject}.`}
      footer={<><button type="button" className="btn" onClick={onClose} disabled={!!busy}>Cancel</button><button type="button" className="btn btn--primary" disabled={!!busy || !toId} onClick={() => void go()}>{busy ? `Moving ${busy.done} of ${busy.total}…` : toMe ? "Take ownership" : "Transfer"}</button></>}>
      <div className="acct__form" style={{ maxWidth: "none" }}>
        {!toMe && <UserPicker id="tr-user" label="New owner" picked={target} onPick={setTarget} exclude={projects.map((p) => p.ownerId).filter((x): x is string => !!x)} autoFocus />}
        <div className="field">
          <label className="field__label" htmlFor="tr-keep">{toMe ? `Keep ${from} on ${many ? "them" : "it"} as` : `Keep the previous owner (${from}) as`}</label>
          <select id="tr-keep" className="input" value={keep === false ? "none" : keep} onChange={(e) => setKeep(e.target.value === "none" ? false : (e.target.value as KeepAccess))}>
            <option value="editor">Editor</option><option value="manager">Admin</option><option value="none">No access</option>
          </select>
          <small className="field__hint">{keep === "editor" ? "They can still open and edit, but can no longer share, rename or delete." : keep === "manager" ? "Project admin: can manage sharing and settings, but cannot delete or transfer the project." : "They lose access to the project at once."}</small>
        </div>
        <p className="acct__note">{toMe ? "You" : toName || "The new owner"} will own {many ? "them" : "it"} from now on: renaming, sharing, deleting and transferring are theirs{toMe ? "" : " (and an administrator can always step in)"}. <b>{many ? "Their" : "Its"} storage is charged to {toMe ? "your" : toName ? `${toName}’s` : "the new owner’s"} quota</b>, not to {from}’s, and the transfer is recorded in the audit log.</p>
        {error && <p className="field__error" role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}
