import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Navigate } from "react-router-dom";
import { KeyRound, LogOut, MonitorSmartphone, Bot } from "lucide-react";
import type { AuthSessionInfo } from "@typst-collab/shared";
import { toast } from "~/lib/toasts";
import { errorMessage } from "~/lib/api";
import { changePassword, logout, logoutEverywhere, ipsVisible, useAuth } from "~/lib/auth";
import { formatIp } from "~/lib/ip";
import { relativeTime } from "~/lib/time";
import { PasswordField } from "./AuthShell";
import { InvitesPanel } from "./AdminInvites";
import { StrengthMeter, weakPasswordMessage } from "./SetupPage";
import { passwordProblem } from "./password";
import { InstanceRoleChip } from "./RoleChip";
import { ProfileEditor } from "./ProfileEditor";
import { AppBar } from "./AppBar";
import { authApi } from "./authApi";
import { describeUserAgent } from "./userAgent";
import "./auth.css";

function PasswordCard() {
  const user = useAuth((s) => s.me?.user);
  const [cur, setCur] = useState(""); const [pw, setPw] = useState(""); const [again, setAgain] = useState("");
  const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false); const [touched, setTouched] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setTouched(true);
    const p = passwordProblem(pw, again, cur);
    if (p || !cur) { setErr(p ?? "Enter your current password."); return; }
    setBusy(true); setErr(null);
    try { await changePassword(cur, pw); toast.success("Password changed", "Your other sessions were signed out."); setCur(""); setPw(""); setAgain(""); setTouched(false); }
    catch (x) { setErr(weakPasswordMessage(x)); }
    finally { setBusy(false); }
  };
  return (
    <section className="acct__card" aria-labelledby="acct-pw">
      <h2 id="acct-pw">Password</h2>
      <form className="acct__form" onSubmit={(e) => void submit(e)} noValidate>
        <PasswordField id="acct-cur" label="Current password" value={cur} onChange={(e) => setCur(e.target.value)} autoComplete="current-password" />
        <PasswordField id="acct-new" label="New password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" hint={<StrengthMeter password={pw} username={user?.username} />} />
        <PasswordField id="acct-again" label="Confirm new password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" error={touched && again && again !== pw ? "The two passwords do not match." : null} />
        {err && <p className="field__error" role="alert">{err}</p>}
        <div><button type="submit" className="btn" disabled={busy}><KeyRound size={14} />{busy ? "Saving…" : "Change password"}</button></div>
      </form>
    </section>
  );
}

function SessionsCard() {
  const [list, setList] = useState<AuthSessionInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => { authApi.sessions().then(setList, (e) => setError(errorMessage(e))); }, []);
  useEffect(load, [load]);
  const revoke = async (s: AuthSessionInfo) => {
    try { const r = await authApi.revokeSession(s.id); if (r.current) { location.assign("/login"); return; } toast.success("Session signed out"); load(); }
    catch (e) { toast.error("Couldn’t sign it out", errorMessage(e)); }
  };
  const showIp = ipsVisible();
  return (
    <section className="acct__card" aria-labelledby="acct-sess">
      <h2 id="acct-sess">Active sessions</h2>
      {error && <p className="field__error" role="alert">{error}</p>}
      {!list && !error && <p className="acct__note">Loading…</p>}
      <ul className="sess" style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {list?.map((s) => (
          <li key={s.id} className="sess__row">
            <div className="sess__main">
              <b title={s.userAgent ?? undefined}><MonitorSmartphone size={13} style={{ verticalAlign: "-2px", marginRight: 6 }} aria-hidden="true" />{describeUserAgent(s.userAgent)}{s.current && <span className="rolechip rolechip--owner" style={{ marginLeft: 8 }}>This device</span>}</b>
              <small>{showIp && s.ip ? `${formatIp(s.ip).text} · ` : ""}active {relativeTime(s.lastSeenAt)}, signed in {relativeTime(s.createdAt)}</small>
            </div>
            <button type="button" className="btn btn--sm" onClick={() => void revoke(s)}>{s.current ? "Sign out" : "Revoke"}</button>
          </li>
        ))}
      </ul>
      {list && list.length > 1 && <div><button type="button" className="btn btn--sm btn--danger" onClick={() => void logoutEverywhere()}><LogOut size={13} />Sign out everywhere</button></div>}
    </section>
  );
}

export function AccountPage() {
  const me = useAuth((s) => s.me);
  const usersCanInvite = useAuth((s) => s.config?.usersCanInvite);
  if (!me) return <Navigate to="/login?next=%2Faccount" replace />;
  const u = me.user;
  const canInvite = usersCanInvite && u.role !== "admin";
  return (
    <div className="acct">
      <AppBar area="account" />
      <main className="acct__main">
        <div className="acct__col">
          <h1 className="acct__h">Account</h1>
          <section className="acct__card" aria-labelledby="acct-profile">
            <h2 id="acct-profile">Profile</h2>
            <div className="acct__who">
              <div><small>Signed in as</small><b>@{u.username}</b></div>
              <InstanceRoleChip role={u.role} />
            </div>
            <ProfileEditor name={u.displayName} icon={u.icon} color={u.color} />
            <p className="acct__note">Your name, avatar and colour are shown to everyone in the projects you open, and on the text you write. Changes apply at once, in every open project.</p>
          </section>
          <PasswordCard />
          <SessionsCard />
          {canInvite && <InvitesPanel embedded />}
          <section className="acct__card" aria-labelledby="acct-agents">
            <h2 id="acct-agents"><Bot size={13} style={{ verticalAlign: "-2px", marginRight: 6 }} aria-hidden="true" />Agent tokens</h2>
            <p className="acct__note">AI agents will connect with a personal token, created here, with a label and a read or write scope. Tokens arrive in a later update.</p>
          </section>
          <div><button type="button" className="btn" onClick={() => void logout()}><LogOut size={14} />Sign out</button></div>
        </div>
      </main>
    </div>
  );
}
