import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Link2, Plus, Trash2, UserPlus, Users, X } from "lucide-react";
import type { LinkRole, MemberRole, ProjectMembers, ProjectUsageInfo, ShareLinkInfo, UserRef } from "@typst-collab/shared";
import { Dialog } from "~/ui/Dialog";
import { Avatar } from "~/ui/Avatar";
import { Tip } from "~/ui/Tooltip";
import { confirmDialog } from "~/ui/confirm";
import { toast } from "~/lib/toasts";
import { ApiError, errorMessage } from "~/lib/api";
import { useAuth } from "~/lib/auth";
import { relativeTime } from "~/lib/time";
import { authApi, usageApi } from "./authApi";
import { StorageDialog } from "./StorageDialog";
import { TransferDialog } from "./TransferDialog";
import { refreshAccess } from "./access";
import { UsageMeter } from "./UsageMeter";
import { SecretLine } from "./TokenParts";
import { formatBytes } from "~/lib/time";
import { ProjectRoleChip } from "./RoleChip";
import { DEFAULT_EXPIRY, EXPIRY_OPTIONS, LINK_ROLE_OPTIONS, ROLE_OPTIONS, STATUS_LABEL, buildNewLink, editorAllowed, emptyLinkForm, expiryLabel, linkAbilities, roleLabel, usageLabel, type LinkForm } from "./share";
import "./share.css";

type Tab = "people" | "links";
const asIdentity = (u: UserRef) => ({ name: u.displayName, icon: u.icon, color: u.color });

/** Words for a failed share call. */
export function shareErrorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "too_many_links") return "This project already has the most links the server allows. Revoke or delete one first.";
    if (e.code === "guest_edit_disabled") return "An administrator turned off editor links that need no account. Ask for sign-in, or choose Commenter or Viewer.";
    if (e.code === "user_not_found" || (e.status === 404 && /user/i.test(e.message))) return "No account has that username.";
  }
  return errorMessage(e);
}

/**
 * The project's Share dialog (owner and admins, accounts mode): People (members by username) and Links (guest links).
 * The address of a link exists only in this component's state, only right after it was created: the server never returns it again.
 */
export function ShareDialog({ open, onClose, projectId, projectName }: { open: boolean; onClose(): void; projectId: string; projectName: string }) {
  const [tab, setTab] = useState<Tab>("people");
  useEffect(() => { if (open) setTab("people"); }, [open]);
  const [storage, setStorage] = useState(false);
  const [usage, setUsage] = useState<ProjectUsageInfo | null>(null);
  useEffect(() => { if (open) usageApi.project(projectId).then((u) => setUsage(typeof u?.totalBytes === "number" ? u : null), () => setUsage(null)); else setUsage(null); }, [open, projectId]);
  const tabs: { id: Tab; label: string; icon: typeof Users }[] = [{ id: "people", label: "People", icon: Users }, { id: "links", label: "Links", icon: Link2 }];
  return (
    <Dialog open={open} onClose={onClose} title={`Share “${projectName}”`} width={640} description="By account, or with a link."
      headerExtra={
        <div className="segmented share__tabs" role="tablist" aria-label="Sharing">
          {tabs.map((t) => (
            <button key={t.id} type="button" role="tab" id={`share-tab-${t.id}`} aria-selected={tab === t.id} aria-controls={`share-panel-${t.id}`} onClick={() => setTab(t.id)}><t.icon size={13} aria-hidden="true" />{t.label}</button>
          ))}
        </div>
      }
      footer={<>
        {usage && (
          <button type="button" className="share__storage" onClick={() => setStorage(true)} aria-label="Open storage details">
            <span className="tnum">{formatBytes(usage.totalBytes)} · {usage.fileCount.toLocaleString("en")} {usage.fileCount === 1 ? "file" : "files"}</span>
            {usage.owner && usage.owner.limitBytes !== null && <UsageMeter used={usage.owner.usedBytes} limit={usage.owner.limitBytes} compact label="Owner storage" />}
          </button>
        )}
        <button type="button" className="btn" onClick={onClose}>Done</button>
      </>}>
      <div className="share" role="tabpanel" id={`share-panel-${tab}`} aria-labelledby={`share-tab-${tab}`}>
        {tab === "people" ? <PeopleTab projectId={projectId} projectName={projectName} /> : <LinksTab projectId={projectId} />}
      </div>
      <StorageDialog open={storage} onClose={() => setStorage(false)} projectId={projectId} projectName={projectName} />
    </Dialog>
  );
}

/* ---------------------------------------------------------------- People */

function RoleSelect({ value, onChange, label, id, disabled, options = ROLE_OPTIONS }: { value: MemberRole; onChange(r: MemberRole): void; label: string; id?: string; disabled?: boolean; options?: typeof ROLE_OPTIONS }) {
  // the current role stays listed even when this person could not grant it themselves
  const list = options.some((o) => o.id === value) ? options : [...options, ...ROLE_OPTIONS.filter((o) => o.id === value)];
  return (
    <select id={id} className="input share__select" aria-label={label} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as MemberRole)}>
      {list.map((o) => <option key={o.id} value={o.id} title={o.hint}>{o.label}</option>)}
    </select>
  );
}

function PeopleTab({ projectId, projectName }: { projectId: string; projectName: string }) {
  const me = useAuth((a) => a.me?.user);
  const [transferring, setTransferring] = useState<null | "pick" | "me">(null);
  const [data, setData] = useState<ProjectMembers | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<UserRef | null>(null);
  const [hits, setHits] = useState<UserRef[]>([]);
  const [role, setRole] = useState<MemberRole>("editor");
  const [busy, setBusy] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const listId = useId();
  const seq = useRef(0);

  const load = useCallback(() => { authApi.members(projectId).then((m) => { setData(m); setError(null); }, (e) => setError(errorMessage(e))); }, [projectId]);
  useEffect(load, [load]);

  // look people up as the owner types (after two characters, once typing pauses)
  useEffect(() => {
    const term = q.trim();
    if (picked || term.length < 2) { setHits([]); return; }
    const mine = ++seq.current;
    const t = window.setTimeout(() => {
      authApi.lookup(term).then((r) => { if (seq.current === mine) setHits(r.filter((u) => !data?.members.some((m) => m.id === u.id) && u.id !== data?.owner?.id)); }, () => { if (seq.current === mine) setHits([]); });
    }, 200);
    return () => window.clearTimeout(t);
  }, [q, picked, data]);

  const add = async () => {
    const term = q.trim().replace(/^@/, "");
    if (!picked && !term) return;
    setBusy(true); setAddError(null);
    try {
      const m = await authApi.setMember(projectId, picked ? { userId: picked.id } : { username: term }, role);
      setData(m); setQ(""); setPicked(null); setHits([]);
      toast.success(`Added ${picked?.displayName ?? term}`, `${roleLabel(role)} on this project.`);
    } catch (e) { setAddError(shareErrorMessage(e)); }
    finally { setBusy(false); }
  };
  const change = async (userId: string, r: MemberRole, allowClone: boolean) => {
    setData((d) => (d ? { ...d, members: d.members.map((m) => (m.id === userId ? { ...m, role: r, allowClone } : m)) } : d)); // shown at once, corrected by the answer
    try { setData(await authApi.setMemberClone(projectId, userId, r, allowClone)); } catch (e) { toast.error("Couldn’t change that", shareErrorMessage(e)); load(); }
  };
  const remove = async (m: ProjectMembers["members"][number]) => {
    const ok = await confirmDialog({ title: `Remove ${m.displayName}?`, message: "They lose access to this project at once. Their past edits and comments stay.", confirmLabel: "Remove", danger: true });
    if (!ok) return;
    try { setData(await authApi.removeMember(projectId, m.id)); } catch (e) { toast.error("Couldn’t remove them", shareErrorMessage(e)); }
  };

  const ownerRef = data?.owner ?? null;
  const iAmOwner = !!ownerRef && ownerRef.id === me?.id;
  const iAmAdmin = me?.role === "admin";
  const mayTransfer = iAmOwner || iAmAdmin; // owners and site administrators; a project admin (manager) manages sharing only
  const mayManage = data?.canManageMembers !== false;
  const target = [{ id: projectId, name: projectName, ownerName: ownerRef?.displayName ?? null, ownerId: ownerRef?.id ?? null }];
  const moved = () => {
    load();
    // the rights behind this dialog changed (a regular owner who hands a project over is an editor now; an admin who takes it is its owner)
    void refreshAccess(authApi.access, true);
  };

  return (
    <div className="share__stack">
      <section className="own" aria-labelledby="own-h">
        <h3 id="own-h" className="own__h">Ownership</h3>
        <div className="own__row">
          {ownerRef ? <Avatar identity={asIdentity(ownerRef)} size={30} live /> : null}
          <div className="share__who"><b>{ownerRef ? `${ownerRef.displayName}${iAmOwner ? " (you)" : ""}` : data ? "No owner" : "…"}</b><small>{ownerRef ? `@${ownerRef.username}` : "Loading…"}</small></div>
          <ProjectRoleChip role="owner" viaAdmin={false} />
        </div>
        {data && mayTransfer && (
          <div className="own__actions">
            {iAmAdmin && !iAmOwner && <button type="button" className="btn btn--sm btn--primary" onClick={() => setTransferring("me")}>Make me the owner</button>}
            <button type="button" className="btn btn--sm" onClick={() => setTransferring("pick")}>Transfer ownership…</button>
          </div>
        )}
        {iAmAdmin && !iAmOwner && data && <p className="acct__note">You can manage this project as a site administrator. Make yourself the owner to have it under My projects.</p>}
        {data && !mayTransfer && <p className="acct__note">You are a project admin: you can manage sharing, but only the owner (or a site administrator) can transfer or delete the project.</p>}
      </section>
      {transferring && <TransferDialog open onClose={() => setTransferring(null)} projects={target} toMe={transferring === "me"} onDone={moved} />}
      <form className="share__add" hidden={!mayManage} onSubmit={(e) => { e.preventDefault(); void add(); }}>
        <div className="field share__grow">
          <label className="field__label" htmlFor="sh-user">Add by username</label>
          <div className="share__combo">
            <input
              id="sh-user" className="input" value={picked ? picked.displayName : q} autoComplete="off" spellCheck={false} autoCapitalize="off" placeholder="Name or username"
              role="combobox" aria-expanded={hits.length > 0} aria-controls={listId} aria-autocomplete="list" aria-invalid={!!addError}
              onChange={(e) => { setPicked(null); setQ(e.target.value); setAddError(null); }}
            />
            {picked && <button type="button" className="icon-btn icon-btn--sm share__clear" aria-label="Clear" onClick={() => { setPicked(null); setQ(""); }}><X size={13} /></button>}
            {hits.length > 0 && (
              <ul className="share__hits" id={listId} role="listbox" aria-label="Matching accounts">
                {hits.map((u) => (
                  <li key={u.id} role="option" aria-selected={false}>
                    <button type="button" onClick={() => { setPicked(u); setQ(u.username); setHits([]); }}>
                      <Avatar identity={asIdentity(u)} size={22} live /><span><b>{u.displayName}</b><small>@{u.username}</small></span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
        <div className="field">
          <label className="field__label" htmlFor="sh-role">Role</label>
          <RoleSelect id="sh-role" value={role} onChange={setRole} label="Role" />
        </div>
        <button type="submit" className="btn btn--primary share__addbtn" disabled={busy || (!picked && !q.trim())}><UserPlus size={14} />{busy ? "Adding…" : "Add"}</button>
      </form>
      {addError && <p className="field__error" role="alert">{addError}</p>}
      <p className="acct__note" hidden={!mayManage}>{ROLE_OPTIONS.find((o) => o.id === role)?.hint} Only people with an account on this server can be added here.</p>

      {error && <p className="field__error" role="alert">{error}</p>}
      {!data && !error && <p className="acct__note">Loading…</p>}
      {data && (
        <ul className="share__list" aria-label="People with access">
          {data.members.map((m) => (
            <li key={m.id} className="share__row">
              <Avatar identity={asIdentity(m)} size={30} live />
              <div className="share__who"><b>{m.displayName}</b><small>@{m.username}</small></div>
              <label className="share__check"><input type="checkbox" checked={m.allowClone} disabled={m.canChange === false} onChange={(e) => void change(m.id, m.role, e.target.checked)} /><span>Can copy</span></label>
              {m.canChange === false ? <ProjectRoleChip role={m.role} /> : <RoleSelect value={m.role} onChange={(r) => void change(m.id, r, m.allowClone)} label={`Role of ${m.displayName}`} />}
              {m.canRemove !== false ? <Tip label="Remove"><button type="button" className="icon-btn icon-btn--sm" aria-label={`Remove ${m.displayName}`} onClick={() => void remove(m)}><X size={14} /></button></Tip> : <span className="share__noremove" aria-hidden="true" />}
            </li>
          ))}
          {data.members.length === 0 && <li className="share__empty">Only you for now. Add someone above, or use a link.</li>}
        </ul>
      )}
    </div>
  );
}

/* ----------------------------------------------------------------- Links */

/** A link's address, shown once, with a copy button. It lives in state only. */
function CreatedLink({ url, link, onDone }: { url: string; link: ShareLinkInfo; onDone(): void }) {
  return (
    <section className="share__created secret" aria-label="New link">
      <SecretLine value={url} label="Share link" copyLabel="Copy link" />
      <p className="acct__note">Shown once. Opens the project as {link.role === "editor" ? "an editor" : link.role === "commenter" ? "a commenter" : "a viewer"}{link.requireAccount ? " after sign-in" : ""} · {expiryLabel(link)}. You can revoke it any time.</p>
      <div><button type="button" className="btn btn--sm" onClick={onDone}>Done</button></div>
    </section>
  );
}

function NewLinkForm({ projectId, onCreated, onCancel }: { projectId: string; onCreated(r: { link: ShareLinkInfo; url: string }): void; onCancel(): void }) {
  const config = useAuth((s) => s.config);
  const [f, setF] = useState<LinkForm>(emptyLinkForm);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof LinkForm>(k: K, v: LinkForm[K]) => setF((p) => ({ ...p, [k]: v }));
  const editorOk = editorAllowed(config, f.requireAccount);
  // an editor link that anonymous guests could use may be switched off by the administrator
  useEffect(() => { if (f.role === "editor" && !editorOk) setF((p) => ({ ...p, role: "commenter" })); }, [f.role, editorOk]);
  const submit = async () => {
    const body = buildNewLink(f);
    if (!body) { setError("The use limit is a whole number from 1 to 100000, or empty for no limit."); return; }
    setBusy(true); setError(null);
    try { const r = await authApi.createShare(projectId, body); onCreated({ link: r.link, url: r.url }); }
    catch (e) { setError(shareErrorMessage(e)); setBusy(false); }
  };
  return (
    <form className="share__new" onSubmit={(e) => { e.preventDefault(); void submit(); }} noValidate>
      <div className="share__grid">
        <div className="field">
          <label className="field__label" htmlFor="sl-role">Can</label>
          <select id="sl-role" className="input" value={f.role} onChange={(e) => set("role", e.target.value as LinkRole)}>
            {LINK_ROLE_OPTIONS.map((o) => <option key={o.id} value={o.id} disabled={o.id === "editor" && !editorOk}>{o.id === "viewer" ? "View" : o.id === "commenter" ? "Comment" : "Edit"}{o.id === "editor" && !editorOk ? " (needs sign-in)" : ""}</option>)}
          </select>
        </div>
        <div className="field">
          <label className="field__label" htmlFor="sl-exp">Expires</label>
          <select id="sl-exp" className="input" value={f.expires} onChange={(e) => set("expires", e.target.value as typeof DEFAULT_EXPIRY)}>
            {EXPIRY_OPTIONS.map((o) => <option key={o.id} value={o.id}>{o.id === "never" ? "Never" : `In ${o.label}`}</option>)}
          </select>
        </div>
        <div className="field share__span">
          <label className="field__label" htmlFor="sl-label">Label <span className="share__opt">(optional, only you see it)</span></label>
          <input id="sl-label" className="input" value={f.label} maxLength={80} placeholder="For example: reviewers" onChange={(e) => set("label", e.target.value)} />
        </div>
        <div className="field">
          <label className="field__label" htmlFor="sl-max">Use limit <span className="share__opt">(optional)</span></label>
          <input id="sl-max" className="input" inputMode="numeric" value={f.maxUses} placeholder="Unlimited" onChange={(e) => set("maxUses", e.target.value)} />
        </div>
      </div>
      <div className="share__checks">
        <label className="share__check"><input type="checkbox" checked={f.requireAccount} onChange={(e) => set("requireAccount", e.target.checked)} /><span><b>Require an account</b><small>Visitors sign in or register first. Without it, anyone with the link joins as a guest.</small></span></label>
        <label className="share__check"><input type="checkbox" checked={f.allowClone} onChange={(e) => set("allowClone", e.target.checked)} /><span><b>Allow copying</b><small>People using this link can copy the project to their own account.</small></span></label>
      </div>
      {error && <p className="field__error" role="alert">{error}</p>}
      <div className="share__actions">
        <button type="button" className="btn" onClick={onCancel}>Cancel</button>
        <button type="submit" className="btn btn--primary" disabled={busy}><Link2 size={14} />{busy ? "Creating…" : "Create link"}</button>
      </div>
    </form>
  );
}

function LinkRow({ link, onRevoke, onDelete }: { link: ShareLinkInfo; onRevoke(): void; onDelete(): void }) {
  const live = link.status === "active";
  return (
    <li className={`share__link${live ? "" : " is-off"}`}>
      <div className="share__linkmain">
        <div className="share__linkhead">
          <b>{link.label || "Untitled link"}</b>
          <span className={`rolechip rolechip--${link.role === "editor" ? "editor" : link.role === "commenter" ? "commenter" : "viewer"}`}>{roleLabel(link.role)}</span>
          {(link.status === "active" || link.status === "exhausted") && <span className={`share__status share__status--${link.status}`}>{STATUS_LABEL[link.status]}</span>}
        </div>
        <small>{expiryLabel(link)} · {usageLabel(link)}{link.lastUsedAt ? ` · last used ${relativeTime(link.lastUsedAt)}` : ""}</small>
        <small>{linkAbilities(link)}{link.createdBy ? ` · made by ${link.createdBy.displayName}` : ""}</small>
      </div>
      {live
        ? <button type="button" className="btn btn--sm" onClick={onRevoke}>Revoke</button>
        : <Tip label="Remove from the list"><button type="button" className="icon-btn icon-btn--sm" aria-label={`Delete link ${link.label || ""}`.trim()} onClick={onDelete}><Trash2 size={14} /></button></Tip>}
    </li>
  );
}

function LinksTab({ projectId }: { projectId: string }) {
  const [links, setLinks] = useState<ShareLinkInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<{ link: ShareLinkInfo; url: string } | null>(null);
  const load = useCallback(() => { authApi.shares(projectId).then((l) => { setLinks(l); setError(null); }, (e) => setError(errorMessage(e))); }, [projectId]);
  useEffect(load, [load]);

  const revoke = async (l: ShareLinkInfo) => {
    const ok = await confirmDialog({ title: "Revoke this link?", message: `${l.activeGuests > 0 ? `${l.activeGuests} ${l.activeGuests === 1 ? "person is" : "people are"} in the project through it and will be signed out at once. ` : ""}Nobody can open the project with this link any more.`, confirmLabel: "Revoke link", danger: true });
    if (!ok) return;
    try { await authApi.updateShare(projectId, l.id, { revoked: true }); toast.success("Link revoked"); load(); } catch (e) { toast.error("Couldn’t revoke the link", shareErrorMessage(e)); }
  };
  const del = async (l: ShareLinkInfo) => {
    try { await authApi.deleteShare(projectId, l.id); load(); } catch (e) { toast.error("Couldn’t delete the link", shareErrorMessage(e)); }
  };

  return (
    <div className="share__stack">
      {created ? <CreatedLink url={created.url} link={created.link} onDone={() => { setCreated(null); load(); }} /> : creating
        ? <NewLinkForm projectId={projectId} onCancel={() => setCreating(false)} onCreated={(r) => { setCreating(false); setCreated(r); load(); }} />
        : (
          <div className="share__lead">
            <p className="acct__note">Anyone with a link can open this project in the browser, with the role you choose. Links can expire and be revoked at any time.</p>
            <button type="button" className="btn btn--primary" onClick={() => setCreating(true)}><Plus size={14} />New link</button>
          </div>
        )}
      {error && <p className="field__error" role="alert">{error}</p>}
      {!links && !error && <p className="acct__note">Loading…</p>}
      {links && links.length === 0 && !creating && !created && <p className="share__empty">No links yet.</p>}
      {links && links.length > 0 && (
        <>
          <ul className="share__links" aria-label="Share links">
            {links.map((l) => <LinkRow key={l.id} link={l} onRevoke={() => void revoke(l)} onDelete={() => void del(l)} />)}
          </ul>
          <p className="acct__note">A link’s address is shown only when you create it. To share it again, make a new link.</p>
        </>
      )}
    </div>
  );
}
