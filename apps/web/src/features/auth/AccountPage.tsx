import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useStackedTables } from "~/lib/stackTables";
import { Navigate, useLocation } from "react-router-dom";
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
import { StorageCard } from "./StorageCard";
import { TokensCard } from "./TokensCard";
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
        <div><button type="submit" className="btn" disabled={busy}>{busy ? "Saving…" : "Change password"}</button></div>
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
      <h2 id="acct-sess">Sessions</h2>
      {error && <p className="field__error" role="alert">{error}</p>}
      {!list && !error && <p className="acct__note">Loading…</p>}
      <ul className="tok sess">
        {list?.map((s) => (
          <li key={s.id} className="tok__row sess__row">
            <div className="tok__main sess__main">
              <b title={s.userAgent ?? undefined}>{describeUserAgent(s.userAgent)}{s.current && <span className="sess__here"> · this device</span>}</b>
              <small>{showIp && s.ip ? `${formatIp(s.ip).text} · ` : ""}active {relativeTime(s.lastSeenAt)}, signed in {relativeTime(s.createdAt)}</small>
            </div>
            <button type="button" className="tbtn tbtn--danger" onClick={() => void revoke(s)}>{s.current ? "Sign out" : "Revoke"}</button>
          </li>
        ))}
      </ul>
      {list && list.length > 1 && <div><button type="button" className="tbtn tbtn--danger" onClick={() => void logoutEverywhere()}>Sign out everywhere</button></div>}
    </section>
  );
}

export function AccountPage() {
  const mainRef = useRef<HTMLElement>(null);
  useStackedTables(mainRef);
  const me = useAuth((s) => s.me);
  const usersCanInvite = useAuth((s) => s.config?.usersCanInvite);
  const { hash } = useLocation();
  useEffect(() => { if (hash) window.setTimeout(() => document.getElementById(hash.slice(1))?.scrollIntoView({ block: "start" }), 120); }, [hash]);
  if (!me) return <Navigate to="/login?next=%2Faccount" replace />;
  const u = me.user;
  const canInvite = usersCanInvite && u.role !== "admin";
  return (
    <div className="acct">
      <AppBar area="account" />
      <main className="acct__main" ref={mainRef}>
        <div className="acct__col">
          <h1 className="acct__h">Account</h1>
          <section className="acct__card" aria-labelledby="acct-profile">
            <h2 id="acct-profile">Profile</h2>
            <dl className="dl">
              <div className="dl__row"><dt>Username</dt><dd>@{u.username}<InstanceRoleChip role={u.role} /></dd></div>
            </dl>
            <ProfileEditor name={u.displayName} icon={u.icon} color={u.color} />
            <p className="acct__note">Everyone in your projects sees your name, avatar and colour.</p>
          </section>
          <StorageCard />
          <PasswordCard />
          <SessionsCard />
          {canInvite && <InvitesPanel embedded />}
          <TokensCard />
          <div className="acct__foot"><button type="button" className="tbtn tbtn--quiet" onClick={() => void logout()}>Sign out</button></div>
        </div>
      </main>
    </div>
  );
}
