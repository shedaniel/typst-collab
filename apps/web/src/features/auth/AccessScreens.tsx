import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { LockKeyhole, LogIn, LinkIcon } from "lucide-react";
import { Wordmark } from "~/app/Logo";
import { useAuth, type GuestEndReason } from "~/lib/auth";
import "./auth.css";

/** One centred card on the signed-out backdrop: a glyph, a title, a sentence, and the way out. */
export function NoticeScreen({ title, lead, actions, glyph }: { title: string; lead: ReactNode; actions?: ReactNode; glyph?: ReactNode }) {
  return (
    <main className="authx">
      <div className="authx__brand"><Wordmark /></div>
      <div className="authx__stage">
        <section className="authx__card" role="alert" aria-labelledby="notice-title">
          {glyph ?? <LinkIcon size={28} strokeWidth={1.5} className="authx__glyph" aria-hidden="true" />}
          <h1 id="notice-title" className="authx__title">{title}</h1>
          <p className="authx__lead">{lead}</p>
          {actions && <div className="authx__actions">{actions}</div>}
        </section>
      </div>
    </main>
  );
}

const GUEST_ENDED: Record<GuestEndReason, { title: string; lead: string }> = {
  revoked: { title: "This link was turned off", lead: "The owner revoked the link you were using, so the project is no longer open to you. What you wrote is saved in the project." },
  expired: { title: "This link has expired", lead: "The link you were using ran out of time. Ask the owner for a new one. What you wrote is saved in the project." },
  disabled: { title: "You no longer have access", lead: "Access to this project was switched off. What you wrote is saved in the project." },
  "access-lost": { title: "You no longer have access", lead: "This project is no longer shared the way it was, or it was deleted. What you wrote is saved in the project." },
  unknown: { title: "This link no longer works", lead: "It was revoked, it expired, or the project is gone. Ask the owner for a new link. What you wrote is saved in the project." },
};

/** A share-link guest whose link or session ended (while the project was open, or on the next request). */
export function GuestEnded({ reason }: { reason: GuestEndReason }) {
  const t = GUEST_ENDED[reason];
  return <NoticeScreen title={t.title} lead={t.lead} actions={<a className="btn btn--primary" href="/login"><LogIn size={14} />Sign in</a>} glyph={<LockKeyhole size={28} strokeWidth={1.5} className="authx__glyph" aria-hidden="true" />} />;
}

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
  const guest = useAuth((s) => s.guest);
  const ended = useAuth((s) => s.ended);
  if (guest) return <GuestEnded reason={ended ?? "unknown"} />;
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
