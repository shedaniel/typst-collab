import { Link } from "react-router-dom";
import { LockKeyhole, LogIn } from "lucide-react";
import { Wordmark } from "~/app/Logo";
import "./auth.css";

/** A project that is not there for this person: deleted, or never shared with them. The server answers both the same way. */
export function ProjectUnavailable() {
  return (
    <main className="authx">
      <Link to="/" className="authx__brand" aria-label="Typst Collab home"><Wordmark /></Link>
      <div className="authx__stage">
        <section className="authx__card" aria-labelledby="pu-title">
          <LockKeyhole size={28} strokeWidth={1.5} className="authx__glyph" aria-hidden="true" />
          <h1 id="pu-title" className="authx__title">Project not found, or no access</h1>
          <p className="authx__lead">The link may be mistyped, the project may have been deleted, or it is not shared with your account. Ask the owner to add you.</p>
          <div className="authx__actions"><Link to="/" className="btn btn--primary">Back to projects</Link></div>
        </section>
      </div>
    </main>
  );
}

/** The socket was closed by the server for good (sign-out, access removed, project gone). */
export function AccessEnded({ code }: { code: 4401 | 4403 | 4404 }) {
  const out = code === 4401;
  return (
    <main className="authx">
      <Link to="/" className="authx__brand" aria-label="Typst Collab home"><Wordmark /></Link>
      <div className="authx__stage">
        <section className="authx__card" role="alert" aria-labelledby="ae-title">
          <LockKeyhole size={28} strokeWidth={1.5} className="authx__glyph" aria-hidden="true" />
          <h1 id="ae-title" className="authx__title">{out ? "Your session ended" : "You no longer have access"}</h1>
          <p className="authx__lead">
            {out ? "Sign in again to continue. Anything you typed was kept in the document until this point." : code === 4403 ? "This project can’t be opened with your current permissions." : "This project was unshared, moved or deleted while you were in it."}
          </p>
          <div className="authx__actions">
            {out ? <a className="btn btn--primary" href={`/login?next=${encodeURIComponent(location.pathname + location.search)}&reason=expired`}><LogIn size={14} />Sign in</a> : <Link to="/" className="btn btn--primary">Back to projects</Link>}
          </div>
        </section>
      </div>
    </main>
  );
}
