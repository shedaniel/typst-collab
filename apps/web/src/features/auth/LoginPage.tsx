import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, Navigate, useSearchParams } from "react-router-dom";
import { AlertCircle, Info, LogIn } from "lucide-react";
import { ApiError } from "~/lib/api";
import { login, safeNext, useAuth } from "~/lib/auth";
import { AuthShell, PasswordField } from "./AuthShell";

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

/** Words for a failed sign-in. Identical for an unknown user, a wrong password and a disabled account: nothing here says which. */
export function loginErrorMessage(e: unknown): { text: string; retryAfter?: number } {
  if (e instanceof ApiError) {
    if (e.status === 429) { const s = Number((e.details as { retryAfterSec?: number } | undefined)?.retryAfterSec) || 60; return { text: "Too many sign-in attempts.", retryAfter: s }; }
    if (e.status === 401 || e.code === "invalid_credentials") return { text: "That username and password don’t match." };
    if (e.status === 0) return { text: "Can’t reach the server. Check your connection and try again." };
    if (e.status >= 500) return { text: "The server had a problem. Try again in a moment." };
  }
  return { text: "Couldn’t sign in. Try again." };
}

export function LoginPage() {
  const [params] = useSearchParams();
  const next = safeNext(params.get("next"));
  const me = useAuth((s) => s.me);
  const registration = useAuth((s) => s.config?.registration);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; retryAfter?: number } | null>(null);
  const [left, setLeft] = useState(0);
  const user = useRef<HTMLInputElement>(null);
  useEffect(() => { user.current?.focus(); }, []);
  useEffect(() => {
    if (!left) return;
    const t = window.setTimeout(() => setLeft((s) => Math.max(0, s - 1)), 1000);
    return () => window.clearTimeout(t);
  }, [left]);

  // already signed in: nothing to do here
  if (me && !me.mustChangePassword && !me.setupRequired) return <Navigate to={next} replace />;
  if (me) return <Navigate to={`/setup?next=${encodeURIComponent(next)}`} replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || left > 0 || !username.trim() || !password) return;
    setBusy(true); setError(null);
    try {
      const r = await login(username.trim(), password);
      // a full page load: nothing from the signed-out page (memoised lookups, warm workers) may survive into the session
      location.assign(r.mustChangePassword || r.setupRequired ? `/setup?next=${encodeURIComponent(next)}` : next);
    } catch (err) {
      const m = loginErrorMessage(err);
      setError(m); setPassword("");
      if (m.retryAfter) setLeft(m.retryAfter);
      setBusy(false);
    }
  };

  return (
    <AuthShell title="Sign in" lead="Use your Typst Collab account to open your projects." footer={registration === "open" ? <>New here? <Link to={`/register?next=${encodeURIComponent(next)}`} className="authx__link">Create an account</Link></> : undefined}>
      {params.get("reason") === "expired" && <div className="authx__note" role="status"><Info size={15} aria-hidden="true" /><span>Your session ended. Sign in to continue where you were.</span></div>}
      <form className="authx__form" onSubmit={(e) => void submit(e)} noValidate>
        <div className="field">
          <label className="field__label" htmlFor="login-user">Username</label>
          <input ref={user} id="login-user" className="input" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="off" spellCheck={false} aria-invalid={!!error} required />
        </div>
        <PasswordField id="login-pass" label="Password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
        {(error || left > 0) && (
          <div className="authx__error" role="alert">
            <AlertCircle size={15} aria-hidden="true" />
            <span>{error?.text}{left > 0 && <> Try again in <b className="tnum">{mmss(left)}</b>.</>}</span>
          </div>
        )}
        <button type="submit" className="btn btn--primary authx__submit" disabled={busy || left > 0 || !username.trim() || !password}>
          <LogIn size={15} aria-hidden="true" />{busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
      <p className="authx__small">There is no self-service password reset. Ask an administrator for a temporary password.</p>
    </AuthShell>
  );
}
