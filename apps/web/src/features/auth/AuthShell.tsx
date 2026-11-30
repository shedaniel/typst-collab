import { useState, type InputHTMLAttributes, type ReactNode } from "react";
import { Eye, EyeOff } from "lucide-react";
import { Wordmark } from "~/app/Logo";
import "./auth.css";

/** The signed-out frame: wordmark, one card, a quiet page-like backdrop. */
export function AuthShell({ title, lead, children, footer, wide }: { title: string; lead?: ReactNode; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  return (
    <main className="authx">
      <div className="authx__brand"><Wordmark /></div>
      <div className="authx__stage">
        <section className={`authx__card${wide ? " authx__card--wide" : ""}`} aria-labelledby="authx-title">
          <h1 id="authx-title" className="authx__title">{title}</h1>
          {lead && <p className="authx__lead">{lead}</p>}
          {children}
        </section>
        {footer && <p className="authx__foot">{footer}</p>}
      </div>
      <div className="authx__sheet authx__sheet--a" aria-hidden="true" />
      <div className="authx__sheet authx__sheet--b" aria-hidden="true" />
    </main>
  );
}

/** A password input with a show/hide toggle. */
export function PasswordField({ label, id, error, hint, ...input }: { label: string; id: string; error?: string | null; hint?: ReactNode } & InputHTMLAttributes<HTMLInputElement>) {
  const [shown, setShown] = useState(false);
  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>{label}</label>
      <div className="pwfield">
        <input {...input} id={id} className="input" type={shown ? "text" : "password"} aria-invalid={!!error} aria-describedby={error ? `${id}-err` : hint ? `${id}-hint` : undefined} spellCheck={false} autoCapitalize="off" />
        <button type="button" className="pwfield__toggle" onClick={() => setShown((s) => !s)} aria-label={shown ? "Hide password" : "Show password"} aria-pressed={shown}>{shown ? <EyeOff size={15} /> : <Eye size={15} />}</button>
      </div>
      {error ? <p className="field__error" id={`${id}-err`} role="alert">{error}</p> : hint ? <div className="field__hint" id={`${id}-hint`}>{hint}</div> : null}
    </div>
  );
}
