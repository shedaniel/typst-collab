import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Navigate, useParams } from "react-router-dom";
import { Ban, Check, Copy, HardDrive, KeyRound, MonitorSmartphone, RefreshCw, MoreHorizontal, ShieldCheck, ShieldOff, Trash2, UserPlus } from "lucide-react";
import type { AdminUser } from "@typst-collab/shared";
import { NotFound } from "~/app/NotFound";
import { Avatar } from "~/ui/Avatar";
import { Dialog } from "~/ui/Dialog";
import { Menu, useMenu, type MenuItem } from "~/ui/Menu";
import { toast } from "~/lib/toasts";
import { errorMessage } from "~/lib/api";
import { isAdmin, useAuth } from "~/lib/auth";
import { formatBytes, relativeTime } from "~/lib/time";
import { AppBar, ADMIN_SECTIONS } from "./AppBar";
import { InstanceRoleChip } from "./RoleChip";
import { adminApi } from "./authApi";
import { InvitesPanel } from "./AdminInvites";
import { SettingsPanel } from "./AdminSettings";
import { AuditPanel } from "./AdminAudit";
import { AdminTokensPanel } from "./AdminTokens";
import { ProjectsPanel } from "./AdminProjects";
import { UserSessionsDialog } from "./UserSessionsDialog";
import { QuotaDialog } from "./QuotaDialog";
import { UsageMeter } from "./UsageMeter";
import "./auth.css";

/** A one-time secret. It lives in this component's state only: never a store, a toast, a log or a URL. */
function TempPasswordDialog({ secret, onClose }: { secret: { username: string; password: string; why: string } | null; onClose(): void }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => { if (!secret) setCopied(false); }, [secret]);
  return (
    <Dialog open={!!secret} onClose={onClose} title="Temporary password" description={secret ? `For ${secret.username}. ${secret.why}` : undefined} width={460}
      footer={<><button type="button" className="btn" onClick={onClose}>Done</button></>}>
      {secret && (
        <div className="temp">
          <div className="temp__box">
            <code aria-label="Temporary password">{secret.password}</code>
            <button type="button" className="btn btn--sm" onClick={() => { void navigator.clipboard?.writeText(secret.password).then(() => setCopied(true)); }}>{copied ? <Check size={13} /> : <Copy size={13} />}{copied ? "Copied" : "Copy"}</button>
          </div>
          <p className="acct__note">This is shown once and cannot be retrieved later. Give it to {secret.username} over a channel you trust; they must choose their own password when they sign in.</p>
        </div>
      )}
    </Dialog>
  );
}

function CreateDialog({ open, onClose, onCreated }: { open: boolean; onClose(): void; onCreated(user: AdminUser, temporaryPassword?: string): void }) {
  const [username, setUsername] = useState(""); const [name, setName] = useState(""); const [role, setRole] = useState<"user" | "admin">("user"); const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setUsername(""); setName(""); setRole("user"); setPassword(""); setError(null); } }, [open]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!/^[A-Za-z0-9._-]{2,32}$/.test(username)) { setError("Usernames are 2 to 32 letters, digits, dots, dashes or underscores."); return; }
    if (password && password.length < 10) { setError("A password needs at least 10 characters, or leave it empty to generate one."); return; }
    setBusy(true); setError(null);
    try {
      const r = await adminApi.createUser({ username, displayName: name.trim() || undefined, role, password: password || undefined });
      onCreated(r.user, r.temporaryPassword);
    } catch (x) { setError(x instanceof Error && (x as { code?: string }).code === "username_taken" ? "That username is taken." : errorMessage(x)); setBusy(false); return; }
    setBusy(false);
  };
  return (
    <Dialog open={open} onClose={onClose} title="New user" description="They sign in with these details and choose their own password the first time." width={460}
      footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="submit" form="create-user" className="btn btn--primary" disabled={busy || !username}><UserPlus size={14} />{busy ? "Creating…" : "Create user"}</button></>}>
      <form id="create-user" className="acct__form" style={{ maxWidth: "none" }} onSubmit={(e) => void submit(e)} noValidate>
        <div className="field"><label className="field__label" htmlFor="nu-user">Username</label><input id="nu-user" className="input" value={username} onChange={(e) => setUsername(e.target.value)} autoCapitalize="off" spellCheck={false} autoComplete="off" /></div>
        <div className="field"><label className="field__label" htmlFor="nu-name">Display name <span style={{ fontWeight: 400, color: "var(--ink-3)" }}>(optional)</span></label><input id="nu-name" className="input" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" /></div>
        <div className="field"><label className="field__label" htmlFor="nu-role">Role</label>
          <select id="nu-role" className="input" value={role} onChange={(e) => setRole(e.target.value as "user" | "admin")}><option value="user">User</option><option value="admin">Admin</option></select></div>
        <div className="field"><label className="field__label" htmlFor="nu-pass">Password <span style={{ fontWeight: 400, color: "var(--ink-3)" }}>(optional)</span></label>
          <input id="nu-pass" className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" placeholder="Leave empty to generate a temporary one" /></div>
        {error && <p className="field__error" role="alert">{error}</p>}
      </form>
    </Dialog>
  );
}

function DeleteDialog({ user, users, onClose, onDone }: { user: AdminUser | null; users: AdminUser[]; onClose(): void; onDone(): void }) {
  const targets = useMemo(() => users.filter((u) => u.id !== user?.id && !u.disabled), [users, user]);
  const [to, setTo] = useState(""); const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null);
  useEffect(() => { setTo(""); setError(null); setBusy(false); }, [user]);
  const needs = (user?.projectCount ?? 0) > 0;
  const go = async () => {
    if (!user) return;
    if (needs && !to) { setError("Choose who takes over their projects."); return; }
    setBusy(true);
    try { const r = await adminApi.deleteUser(user.id, needs ? to : undefined); toast.success(`Deleted ${user.username}`, r.transferredProjects ? `${r.transferredProjects} project${r.transferredProjects === 1 ? "" : "s"} transferred.` : undefined); onDone(); }
    catch (e) { setError(errorMessage(e)); setBusy(false); }
  };
  return (
    <Dialog open={!!user} onClose={onClose} title={`Delete ${user?.username ?? ""}?`} width={460}
      description={needs ? `They own ${user!.projectCount} project${user!.projectCount === 1 ? "" : "s"}. Choose who takes them over.` : "Their account and sessions are removed. This cannot be undone."}
      footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn btn--danger" onClick={() => void go()} disabled={busy || (needs && !to)}><Trash2 size={14} />{busy ? "Deleting…" : "Delete user"}</button></>}>
      {needs && (
        <div className="field"><label className="field__label" htmlFor="del-to">Transfer projects to</label>
          <select id="del-to" className="input" value={to} onChange={(e) => setTo(e.target.value)}><option value="">Choose a user…</option>{targets.map((u) => <option key={u.id} value={u.id}>{u.displayName} (@{u.username})</option>)}</select></div>
      )}
      {error && <p className="field__error" role="alert">{error}</p>}
    </Dialog>
  );
}

function RowMenu({ user, self, onAction }: { user: AdminUser; self: boolean; onAction(kind: "toggle" | "role" | "reset" | "delete" | "sessions" | "limits"): void }) {
  const m = useMenu();
  const items: MenuItem[] = [
    { id: "role", label: user.role === "admin" ? "Make a regular user" : "Make an admin", icon: user.role === "admin" ? <ShieldOff size={14} /> : <ShieldCheck size={14} />, disabled: self, onSelect: () => onAction("role") },
    { id: "toggle", label: user.disabled ? "Enable account" : "Disable account", icon: <Ban size={14} />, disabled: self, onSelect: () => onAction("toggle") },
    { id: "limits", label: "Storage limits…", icon: <HardDrive size={14} />, onSelect: () => onAction("limits") },
    { id: "sessions", label: "Sessions…", icon: <MonitorSmartphone size={14} />, onSelect: () => onAction("sessions") },
    { id: "reset", label: "Reset password…", icon: <KeyRound size={14} />, onSelect: () => onAction("reset") },
    { separator: true },
    { id: "delete", label: "Delete…", icon: <Trash2 size={14} />, danger: true, disabled: self, onSelect: () => onAction("delete") },
  ];
  return (<><button ref={m.ref} type="button" className="icon-btn icon-btn--sm" aria-label={`Actions for ${user.username}`} aria-haspopup="menu" aria-expanded={m.open} onClick={m.toggle}><MoreHorizontal size={16} /></button><Menu items={items} anchor={m.ref} open={m.open} onClose={m.close} placement="bottom-end" label={`Actions for ${user.username}`} /></>);
}

function UsersPanel() {
  const me = useAuth((s) => s.me?.user);
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [creating, setCreating] = useState(false);
  const [secret, setSecret] = useState<{ username: string; password: string; why: string } | null>(null);
  const [deleting, setDeleting] = useState<AdminUser | null>(null);
  const [resetting, setResetting] = useState<AdminUser | null>(null);
  const [sessionsOf, setSessionsOf] = useState<AdminUser | null>(null);
  const [limitsOf, setLimitsOf] = useState<AdminUser | null>(null);
  const [defaults, setDefaults] = useState<{ storageMb: number; projects: number } | null>(null);
  const [recounting, setRecounting] = useState(false);
  useEffect(() => { adminApi.settings().then((s) => setDefaults({ storageMb: s.defaultUserStorageMb, projects: s.defaultUserMaxProjects }), () => undefined); }, []);
  const recount = async () => {
    setRecounting(true);
    try { const r = await adminApi.recomputeUsage(); toast.success("Recounting storage", `${r.scheduled ?? "All"} projects, one after another in the background. Reload in a minute.`); window.setTimeout(load, 4000); }
    catch (e) { toast.error("Couldn’t start the recount", errorMessage(e)); }
    finally { setRecounting(false); }
  };
  const searchRef = useRef<HTMLInputElement>(null);
  const load = useCallback(() => { adminApi.users().then(setUsers, (e) => setError(errorMessage(e))); }, []);
  useEffect(load, [load]);

  const shown = useMemo(() => (users ?? []).filter((u) => !q || `${u.username} ${u.displayName}`.toLowerCase().includes(q.toLowerCase())), [users, q]);
  const patch = async (u: AdminUser, p: Parameters<typeof adminApi.updateUser>[1], ok: string) => {
    try { await adminApi.updateUser(u.id, p); toast.success(ok); load(); } catch (e) { toast.error("Couldn’t update the user", errorMessage(e)); }
  };
  const act = (u: AdminUser, kind: "toggle" | "role" | "reset" | "delete" | "sessions" | "limits") => {
    if (kind === "toggle") void patch(u, { disabled: !u.disabled }, u.disabled ? `${u.username} can sign in again` : `${u.username} was disabled and signed out`);
    else if (kind === "role") void patch(u, { role: u.role === "admin" ? "user" : "admin" }, `${u.username} is now ${u.role === "admin" ? "a regular user" : "an admin"}`);
    else if (kind === "reset") setResetting(u);
    else if (kind === "sessions") setSessionsOf(u);
    else if (kind === "limits") setLimitsOf(u);
    else setDeleting(u);
  };
  const doReset = async () => {
    const u = resetting; if (!u) return;
    try { const r = await adminApi.resetPassword(u.id); setResetting(null); setSecret({ username: u.username, password: r.temporaryPassword, why: "Their sessions were signed out." }); load(); }
    catch (e) { setResetting(null); toast.error("Couldn’t reset the password", errorMessage(e)); }
  };

  return (
    <div className="acct__col" style={{ maxWidth: 1000 }}>
      <h1 className="acct__h">Users</h1>
      <div className="adm__tools">
        <input ref={searchRef} className="input adm__search" type="search" placeholder="Search users" aria-label="Search users" value={q} onChange={(e) => setQ(e.target.value)} />
        <span className="acct__note tnum">{users ? `${shown.length} of ${users.length}` : ""}</span>
        <button type="button" className="btn" style={{ marginLeft: "auto" }} onClick={() => void recount()} disabled={recounting} title="Recount every project’s storage (it also runs hourly)"><RefreshCw size={14} />Recount storage</button>
        <button type="button" className="btn btn--primary" onClick={() => setCreating(true)}><UserPlus size={14} />New user</button>
      </div>
      {error && <p className="field__error" role="alert">{error}</p>}
      <div className="adm__wrap">
        <table className="adm__table">
          <thead><tr><th scope="col">User</th><th scope="col">Role</th><th scope="col">Status</th><th scope="col">Storage</th><th scope="col" className="adm__num">Projects</th><th scope="col">Last sign-in</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {!users && !error && <tr><td colSpan={7} className="acct__note">Loading…</td></tr>}
            {users && shown.length === 0 && <tr><td colSpan={7} className="acct__note">No users match “{q}”.</td></tr>}
            {shown.map((u) => (
              <tr key={u.id} className={u.disabled ? "is-off" : ""}>
                <td><div className="adm__user"><Avatar identity={{ name: u.displayName, icon: u.icon, color: u.color }} size={28} live /><div style={{ minWidth: 0 }}><b>{u.displayName}{u.id === me?.id && " (you)"}</b><small>@{u.username}</small></div></div></td>
                <td><InstanceRoleChip role={u.role} /></td>
                <td>{u.disabled ? <InstanceRoleChip role={u.role} disabled /> : u.mustChangePassword ? <span className="rolechip rolechip--commenter">Must change password</span> : <span className="rolechip rolechip--editor">Active</span>}</td>
                <td style={{ minWidth: 150 }}>{u.role === "admin" ? <span className="acct__note tnum">{formatBytes(u.usedBytes)}, not limited</span> : <UsageMeter used={u.usedBytes} limit={u.effectiveStorageBytes} label={`Storage of ${u.username}`} compact />}</td>
                <td className="adm__num">{u.projectCount}{u.effectiveMaxProjects ? ` / ${u.effectiveMaxProjects}` : ""}</td>
                <td>{u.lastLoginAt ? relativeTime(u.lastLoginAt) : "Never"}</td>
                <td style={{ textAlign: "right" }}><RowMenu user={u} self={u.id === me?.id} onAction={(k) => act(u, k)} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <CreateDialog open={creating} onClose={() => setCreating(false)} onCreated={(u, tmp) => { setCreating(false); load(); toast.success(`Created ${u.username}`); if (tmp) setSecret({ username: u.username, password: tmp, why: "They must change it when they first sign in." }); }} />
      <QuotaDialog user={limitsOf} defaults={defaults} onClose={() => setLimitsOf(null)} onSaved={() => { setLimitsOf(null); load(); }} />
      <UserSessionsDialog user={sessionsOf} onClose={() => setSessionsOf(null)} onChanged={load} />
      <TempPasswordDialog secret={secret} onClose={() => setSecret(null)} />
      <DeleteDialog user={deleting} users={users ?? []} onClose={() => setDeleting(null)} onDone={() => { setDeleting(null); load(); }} />
      <Dialog open={!!resetting} onClose={() => setResetting(null)} title={`Reset ${resetting?.username ?? ""}’s password?`} width={440}
        description="A temporary password is generated and shown once. They are signed out everywhere and must choose a new password at their next sign-in."
        footer={<><button type="button" className="btn" onClick={() => setResetting(null)}>Cancel</button><button type="button" className="btn btn--primary" onClick={() => void doReset()}><KeyRound size={14} />Reset password</button></>}><span /></Dialog>
    </div>
  );
}

/** `/admin/*`: instance administrators only; everyone else gets the plain 404 (the area is not advertised to them). */
export function AdminPage() {
  const me = useAuth((s) => s.me);
  const { section = "users" } = useParams();
  if (!me) return <Navigate to="/login?next=%2Fadmin%2Fusers" replace />;
  if (!isAdmin()) return <NotFound />;
  const known = ADMIN_SECTIONS.find((s) => s.id === section);
  if (!known) return <Navigate to="/admin/users" replace />;
  if (!known.ready) return <Navigate to="/admin/users" replace />;
  return (
    <div className="acct">
      <AppBar area="admin" />
      <main className="acct__main">{section === "invites" ? <InvitesPanel /> : section === "settings" ? <SettingsPanel /> : section === "projects" ? <ProjectsPanel /> : section === "audit" ? <AuditPanel /> : section === "tokens" ? <AdminTokensPanel /> : <UsersPanel />}</main>
    </div>
  );
}
