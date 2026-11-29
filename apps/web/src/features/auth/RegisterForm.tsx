import { useState, type FormEvent } from "react";
import { AlertCircle, UserPlus } from "lucide-react";
import { registerAccount, type Registered } from "~/lib/auth";
import { PasswordField } from "./AuthShell";
import { StrengthMeter } from "./SetupPage";
import { normalizeUsername, registerErrorMessage, registerProblem } from "./register";

/** The account form of an invite and of open registration. The caller decides where to go once the account exists. */
export function RegisterForm({ inviteToken, onRegistered, submitLabel = "Create account" }: { inviteToken?: string; onRegistered(r: Registered): void; submitLabel?: string }) {
  const [username, setUsername] = useState(""); const [name, setName] = useState("");
  const [pw, setPw] = useState(""); const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null); const [touched, setTouched] = useState(false);
  const mismatch = touched && again && again !== pw ? "The two passwords do not match." : null;
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setTouched(true);
    const p = registerProblem({ username, password: pw, again });
    if (p) { setError(p); return; }
    setBusy(true); setError(null);
    try { onRegistered(await registerAccount({ username: normalizeUsername(username), displayName: name.trim() || undefined, password: pw }, inviteToken)); }
    catch (x) { setError(registerErrorMessage(x)); setBusy(false); }
  };
  return (
    <form className="authx__form" onSubmit={(e) => void submit(e)} noValidate>
      <div className="field">
        <label className="field__label" htmlFor="reg-user">Username</label>
        <input id="reg-user" className="input" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="off" spellCheck={false} maxLength={32} aria-invalid={touched && !!error && /username/i.test(error)} />
        <div className="field__hint">3 to 32 characters: lower-case letters, digits, dots, dashes, underscores.</div>
      </div>
      <div className="field">
        <label className="field__label" htmlFor="reg-name">Display name <span className="share__opt">(optional)</span></label>
        <input id="reg-name" className="input" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" maxLength={32} placeholder="What collaborators see" />
      </div>
      <PasswordField id="reg-pass" label="Password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" hint={<StrengthMeter password={pw} username={normalizeUsername(username)} />} />
      <PasswordField id="reg-again" label="Confirm password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" error={mismatch} />
      {error && <div className="authx__error" role="alert"><AlertCircle size={15} aria-hidden="true" /><span>{error}</span></div>}
      <button type="submit" className="btn btn--primary authx__submit" disabled={busy}><UserPlus size={15} aria-hidden="true" />{busy ? "Creating…" : submitLabel}</button>
    </form>
  );
}
