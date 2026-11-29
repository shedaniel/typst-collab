import { useState, type FormEvent } from "react";
import { Navigate, useSearchParams } from "react-router-dom";
import { AlertCircle, KeyRound, ShieldAlert } from "lucide-react";
import { ApiError } from "~/lib/api";
import { changePassword, logout, safeNext, useAuth } from "~/lib/auth";
import { AuthShell, PasswordField } from "./AuthShell";
import { MIN_PASSWORD, passwordProblem, passwordStrength, WEAK_REASONS } from "./password";

export function StrengthMeter({ password, username }: { password: string; username?: string }) {
  const s = passwordStrength(password, username);
  if (!s.label) return <p className="strength strength--idle">At least {MIN_PASSWORD} characters. A few unrelated words make a good password.</p>;
  return (
    <div className={`strength strength--${s.tone}`} aria-live="polite">
      <span className="strength__bar" aria-hidden="true">{[1, 2, 3, 4].map((n) => <i key={n} className={s.score >= n ? "is-on" : ""} />)}</span>
      <span className="strength__label">{s.label}</span>
    </div>
  );
}

export function weakPasswordMessage(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "weak_password") return WEAK_REASONS[(e.details as { reason?: string } | undefined)?.reason ?? ""] ?? "That password is not strong enough.";
    if (e.code === "invalid_credentials") return "The current password is not right.";
    if (e.status === 401) return "Your session ended. Sign in again.";
  }
  return e instanceof Error ? e.message : "Couldn’t change the password.";
}

/** The forced screen: the default admin password (setup) or an administrator's reset has to be replaced before anything else works. */
export function SetupPage() {
  const [params] = useSearchParams();
  const next = safeNext(params.get("next"));
  const me = useAuth((s) => s.me);
  const [current, setCurrent] = useState("");
  const [pw, setPw] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);

  if (!me) return <Navigate to={`/login?next=${encodeURIComponent(next)}`} replace />;
  if (!me.mustChangePassword && !me.setupRequired) return <Navigate to={next} replace />;

  const setup = me.setupRequired && me.user.role === "admin";
  const local = touched ? passwordProblem(pw, again, current) : null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    const p = passwordProblem(pw, again, current);
    if (p || !current) { setError(p ?? "Enter the current password."); return; }
    setBusy(true); setError(null);
    try {
      await changePassword(current, pw);
      location.assign(next); // a full load: the session is now fully usable
    } catch (err) { setError(weakPasswordMessage(err)); setBusy(false); }
  };

  return (
    <AuthShell
      title={setup ? "Choose a new password" : "Set a new password"}
      lead={setup
        ? "This instance still uses the default administrator password. Until it is replaced, nothing else is available, so that a fresh install cannot be used by anyone who guesses it."
        : "An administrator reset your password to a temporary one. Choose your own to continue."}
      footer={<button type="button" className="authx__link" onClick={() => void logout()}>Sign out</button>}
    >
      <div className="authx__note authx__note--warn" role="note"><ShieldAlert size={15} aria-hidden="true" /><span>Signed in as <b>{me.user.username}</b>. Pick something only you know: at least {MIN_PASSWORD} characters.</span></div>
      <form className="authx__form" onSubmit={(e) => void submit(e)} noValidate>
        <PasswordField id="setup-cur" label={setup ? "Current (default) password" : "Temporary password"} value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" autoFocus />
        <PasswordField id="setup-new" label="New password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" hint={<StrengthMeter password={pw} username={me.user.username} />} />
        <PasswordField id="setup-again" label="Confirm new password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" error={touched && again && again !== pw ? "The two passwords do not match." : null} />
        {(error || local) && <div className="authx__error" role="alert"><AlertCircle size={15} aria-hidden="true" /><span>{error ?? local}</span></div>}
        <button type="submit" className="btn btn--primary authx__submit" disabled={busy}><KeyRound size={15} aria-hidden="true" />{busy ? "Saving…" : "Set password and continue"}</button>
      </form>
    </AuthShell>
  );
}
