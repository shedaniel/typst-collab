import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Check, Copy, Link2, Plus, Trash2 } from "lucide-react";
import type { InviteInfo, MemberRole, ProjectSummary, SharePreset } from "@typst-collab/shared";
import { Dialog } from "~/ui/Dialog";
import { Tip } from "~/ui/Tooltip";
import { confirmDialog } from "~/ui/confirm";
import { toast } from "~/lib/toasts";
import { api, ApiError, errorMessage } from "~/lib/api";
import { isAdmin, useAuth } from "~/lib/auth";
import { absoluteTime, relativeTime } from "~/lib/time";
import { inviteApi } from "./authApi";
import { INVITE_EXPIRY_OPTIONS, ROLE_OPTIONS, roleLabel } from "./share";
import type { HomeProject } from "./projectAuth";

const STATUS: Record<InviteInfo["status"], string> = { active: "Active", used: "Used", expired: "Expired" };

/** What an invite grants, for the list. */
export function inviteGrant(i: Pick<InviteInfo, "kind" | "project" | "projectRole">): string {
  const base = i.kind === "admin" ? "Administrator account" : "Account";
  return i.project ? `${base} + ${roleLabel(i.projectRole ?? "viewer")} on ${i.project.name}` : base;
}

function CreateInviteDialog({ open, onClose, onCreated }: { open: boolean; onClose(): void; onCreated(r: { invite: InviteInfo; url: string }): void }) {
  const admin = isAdmin();
  const [kind, setKind] = useState<"user" | "admin">("user");
  const [projectId, setProjectId] = useState("");
  const [role, setRole] = useState<MemberRole>("editor");
  const [note, setNote] = useState("");
  const [expires, setExpires] = useState<Exclude<SharePreset, "never">>("7d");
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setKind("user"); setProjectId(""); setRole("editor"); setNote(""); setExpires("7d"); setError(null); setBusy(false);
    api.projects().then((l) => setProjects((l as HomeProject[]).filter((p) => p.role === "owner" || p.viaAdmin)), () => setProjects([]));
  }, [open]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const r = await inviteApi.create({ kind: admin ? kind : "user", expires, ...(note.trim() ? { note: note.trim().slice(0, 200) } : {}), ...(projectId ? { projectId, projectRole: role } : {}) });
      onCreated({ invite: r.invite, url: r.url });
    } catch (x) {
      setError(x instanceof ApiError && x.code === "registration_closed" ? "Registration is closed, so invites can’t be created. Change it in Settings." : errorMessage(x));
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onClose={onClose} title="New invite" width={480} description="Whoever opens the link creates their own account. It works once."
      footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="submit" form="create-invite" className="btn btn--primary" disabled={busy}><Link2 size={14} />{busy ? "Creating…" : "Create invite"}</button></>}>
      <form id="create-invite" className="acct__form" style={{ maxWidth: "none" }} onSubmit={(e) => void submit(e)} noValidate>
        {admin && (
          <div className="field"><label className="field__label" htmlFor="inv-kind">Account type</label>
            <select id="inv-kind" className="input" value={kind} onChange={(e) => setKind(e.target.value as "user" | "admin")}><option value="user">User</option><option value="admin">Administrator</option></select></div>
        )}
        <div className="field"><label className="field__label" htmlFor="inv-proj">Also give access to a project <span className="share__opt">(optional)</span></label>
          <select id="inv-proj" className="input" value={projectId} onChange={(e) => setProjectId(e.target.value)}><option value="">No project</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>
        {projectId && (
          <div className="field"><label className="field__label" htmlFor="inv-role">Their role on it</label>
            <select id="inv-role" className="input" value={role} onChange={(e) => setRole(e.target.value as MemberRole)}>{ROLE_OPTIONS.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select></div>
        )}
        <div className="field"><label className="field__label" htmlFor="inv-exp">Expires</label>
          <select id="inv-exp" className="input" value={expires} onChange={(e) => setExpires(e.target.value as typeof expires)}>{INVITE_EXPIRY_OPTIONS.map((o) => <option key={o.id} value={o.id}>In {o.label}</option>)}</select></div>
        <div className="field"><label className="field__label" htmlFor="inv-note">Note <span className="share__opt">(optional, they see it)</span></label>
          <input id="inv-note" className="input" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} placeholder="For example: welcome to the thesis project" /></div>
        {error && <p className="field__error" role="alert">{error}</p>}
      </form>
    </Dialog>
  );
}

/** The invite address exists only here and only now. */
function CreatedInviteDialog({ made, onClose }: { made: { invite: InviteInfo; url: string } | null; onClose(): void }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => { if (!made) setCopied(false); }, [made]);
  return (
    <Dialog open={!!made} onClose={onClose} title="Invite link" width={500} description={made ? `${inviteGrant(made.invite)}. Expires ${absoluteTime(made.invite.expiresAt)}.` : undefined} footer={<button type="button" className="btn" onClick={onClose}>Done</button>}>
      {made && (
        <div className="temp">
          <div className="temp__box">
            <textarea className="share__url" readOnly rows={2} value={made.url} aria-label="Invite link" onFocus={(e) => e.currentTarget.select()} />
            <button type="button" className="btn btn--sm btn--primary" onClick={() => { void navigator.clipboard?.writeText(made.url).then(() => setCopied(true)); }}>{copied ? <Check size={13} /> : <Copy size={13} />}{copied ? "Copied" : "Copy link"}</button>
          </div>
          <p className="acct__note">This address is shown once. Send it over a channel you trust. Whoever opens it first creates the account; after that it stops working.</p>
        </div>
      )}
    </Dialog>
  );
}

/** Invites: all of them for administrators, your own for anyone else who is allowed to invite. */
export function InvitesPanel({ embedded }: { embedded?: boolean }) {
  const admin = isAdmin();
  const registration = useAuth((s) => s.config?.registration ?? "closed");
  const [list, setList] = useState<InviteInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [made, setMade] = useState<{ invite: InviteInfo; url: string } | null>(null);
  const load = useCallback(() => { inviteApi.list().then(setList, (e) => setError(errorMessage(e))); }, []);
  useEffect(load, [load]);
  const closed = registration === "closed";
  const remove = async (i: InviteInfo) => {
    const ok = await confirmDialog({ title: "Delete this invite?", message: i.status === "active" ? "The link stops working at once." : "It is removed from the list.", confirmLabel: "Delete", danger: true });
    if (!ok) return;
    try { await inviteApi.remove(i.id); load(); } catch (e) { toast.error("Couldn’t delete the invite", errorMessage(e)); }
  };
  return (
    <div className={embedded ? "inv inv--embedded" : "acct__col inv"} style={embedded ? undefined : { maxWidth: 1000 }}>
      {embedded ? <h2 id="acct-invites">Invites</h2> : <h1 className="acct__h">Invites</h1>}
      <div className="adm__tools">
        <p className="acct__note" style={{ flex: 1 }}>{closed ? "Registration is closed, so invites can’t be created or used. " : "Invite links create accounts without email. "}{closed && admin && <a className="authx__link" href="/admin/settings">Open Settings</a>}</p>
        <button type="button" className="btn btn--primary" disabled={closed} onClick={() => setCreating(true)}><Plus size={14} />New invite</button>
      </div>
      {error && <p className="field__error" role="alert">{error}</p>}
      <div className="adm__wrap">
        <table className="adm__table">
          <thead><tr><th scope="col">Invite</th><th scope="col">Status</th>{admin && <th scope="col">Made by</th>}<th scope="col">Created</th><th scope="col">Expires</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {!list && !error && <tr><td colSpan={6} className="acct__note">Loading…</td></tr>}
            {list && list.length === 0 && <tr><td colSpan={6} className="acct__note">No invites yet.</td></tr>}
            {list?.map((i) => (
              <tr key={i.id} className={i.status === "active" ? "" : "is-off"}>
                <td><div className="adm__user"><div style={{ minWidth: 0 }}><b>{inviteGrant(i)}</b><small>{i.note ? `“${i.note}”` : "No note"}</small></div></div></td>
                <td>{i.status === "active" ? <span className="rolechip rolechip--editor">Active</span> : i.status === "used" ? <span className="rolechip rolechip--viewer" title={i.usedAt ? absoluteTime(i.usedAt) : undefined}>Used{i.usedBy ? ` by @${i.usedBy.username}` : ""}</span> : <span className="rolechip rolechip--commenter">{STATUS[i.status]}</span>}</td>
                {admin && <td>{i.createdBy?.displayName ?? "Deleted account"}</td>}
                <td>{relativeTime(i.createdAt)}</td>
                <td title={absoluteTime(i.expiresAt)}>{i.status === "used" ? "—" : relativeTime(i.expiresAt)}</td>
                <td style={{ textAlign: "right" }}><Tip label="Delete"><button type="button" className="icon-btn icon-btn--sm" aria-label="Delete invite" onClick={() => void remove(i)}><Trash2 size={14} /></button></Tip></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <CreateInviteDialog open={creating} onClose={() => setCreating(false)} onCreated={(r) => { setCreating(false); setMade(r); load(); }} />
      <CreatedInviteDialog made={made} onClose={() => setMade(null)} />
    </div>
  );
}
