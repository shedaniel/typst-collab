import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { AlertCircle, Copy, FileText, LinkIcon, LogIn, UserPlus } from "lucide-react";
import type { ShareResolveInfo } from "@typst-collab/shared";
import { BootScreen } from "~/app/BootScreen";
import { toast } from "~/lib/toasts";
import { ApiError, errorMessage } from "~/lib/api";
import { loginUrl, rememberShareToken, useAuth } from "~/lib/auth";
import { NAME_MAX } from "~/lib/identity";
import { relativeTime } from "~/lib/time";
import { AuthShell } from "./AuthShell";
import { NoticeScreen } from "./AccessScreens";
import { ProjectRoleChip } from "./RoleChip";
import { authApi, publicApi } from "./authApi";
import { ROLE_PROMISE, describeEntryError, entryChoice } from "./shareEntry";

type Load = { s: "loading" } | { s: "ready"; info: ShareResolveInfo } | { s: "error"; e: unknown };

/**
 * `/s/:token`, the front door of a share link. It looks the link up (no side effects), says what the link gives, and only then
 * joins: as a guest with a name of your choice, or with your account (a membership). A link that wants an account sends you to
 * sign in or register and brings you back here.
 */
export function GuestEntryPage() {
  const { token = "" } = useParams();
  const [params] = useSearchParams();
  const wantsCopy = params.get("copy") === "1";
  const navigate = useNavigate();
  const registration = useAuth((s) => s.config?.registration ?? "closed");
  const [load, setLoad] = useState<Load>({ s: "loading" });
  const [name, setName] = useState("");
  const [busy, setBusy] = useState<null | "join" | "copy">(null);
  const [error, setError] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let live = true;
    publicApi.resolveShare(token).then((info) => { if (live) setLoad({ s: "ready", info }); }, (e) => { if (live) setLoad({ s: "error", e }); });
    return () => { live = false; };
  }, [token]);
  useEffect(() => { document.title = "Shared project · Typst Collab"; }, []);
  useEffect(() => { if (load.s === "ready" && entryChoice(load.info) === "guest") nameRef.current?.focus(); }, [load]);

  if (load.s === "loading") return <BootScreen label="Opening the link" />;
  if (load.s === "error") {
    const d = describeEntryError(load.e);
    return <NoticeScreen title={d.title} lead={d.lead} glyph={<LinkIcon size={28} strokeWidth={1.5} className="authx__glyph" aria-hidden="true" />} actions={d.kind === "network" || d.kind === "other" ? <button type="button" className="btn btn--primary" onClick={() => location.reload()}>Try again</button> : <Link to="/" className="btn">Go to Typst Collab</Link>} />;
  }

  const info = load.info;
  const choice = entryChoice(info);
  const here = `/s/${encodeURIComponent(token)}`;

  const join = async (e?: FormEvent) => {
    e?.preventDefault();
    if (busy) return;
    setBusy("join"); setError(null);
    try {
      const r = await publicApi.joinShare(token, name.trim() || undefined);
      if (r.kind === "guest") {
        rememberShareToken(r.projectId, token);
        location.assign(`/p/${r.projectId}`); // a full load: the session cookie is new
        return;
      }
      navigate(`/p/${r.projectId}`);
    } catch (x) {
      if (x instanceof ApiError && x.code === "account_required") { location.assign(loginUrl(here)); return; }
      const d = describeEntryError(x);
      setError(d.kind === "other" ? errorMessage(x) : `${d.title}. ${d.lead}`);
      setBusy(null);
    }
  };
  const copy = async () => {
    if (busy) return;
    setBusy("copy"); setError(null);
    try {
      await publicApi.joinShare(token);
      const p = await authApi.clone(info.project.id);
      toast.success(`Copied “${info.project.name}” to your account`);
      navigate(`/p/${p.id}`);
    } catch (x) { setError(x instanceof ApiError && x.code === "clone_not_allowed" ? "This link doesn’t allow copying." : errorMessage(x)); setBusy(null); }
  };

  return (
    <AuthShell
      title={info.project.name}
      lead={ROLE_PROMISE[info.role]}
      footer={choice === "guest" ? "No account needed. Your name is shown to the people working in the project." : undefined}
    >
      <div className="entry__meta">
        <ProjectRoleChip role={info.role} />
        <span><FileText size={12} aria-hidden="true" /> {info.project.fileCount} {info.project.fileCount === 1 ? "file" : "files"}</span>
        <span>edited {relativeTime(info.project.updatedAt)}</span>
      </div>
      {choice === "guest" && (
        <form className="authx__form" onSubmit={(e) => void join(e)} noValidate>
          <div className="field">
            <label className="field__label" htmlFor="entry-name">Your name <span className="share__opt">(optional)</span></label>
            <input ref={nameRef} id="entry-name" className="input" value={name} maxLength={NAME_MAX} onChange={(e) => setName(e.target.value)} placeholder="A random one is chosen if you leave this empty" autoComplete="nickname" />
          </div>
          {error && <div className="authx__error" role="alert"><AlertCircle size={15} aria-hidden="true" /><span>{error}</span></div>}
          <button type="submit" className="btn btn--primary authx__submit" disabled={!!busy}>{busy === "join" ? "Joining…" : "Continue as guest"}</button>
          <div className="entry__alt">
            <Link to={loginUrl(here)}><LogIn size={13} aria-hidden="true" />Sign in</Link>
            {registration === "open" && <Link to={`/register?next=${encodeURIComponent(here)}`}><UserPlus size={13} aria-hidden="true" />Create an account</Link>}
          </div>
        </form>
      )}
      {choice === "needs-account" && (
        <div className="authx__form">
          <div className="authx__note" role="status"><AlertCircle size={15} aria-hidden="true" /><span>The owner wants everyone who opens this link to have an account.</span></div>
          <Link to={loginUrl(here)} className="btn btn--primary authx__submit"><LogIn size={15} aria-hidden="true" />Sign in to continue</Link>
          {registration === "open" && <Link to={`/register?next=${encodeURIComponent(here)}`} className="btn authx__submit"><UserPlus size={15} aria-hidden="true" />Create an account</Link>}
        </div>
      )}
      {choice === "open" && (
        <div className="authx__form">
          {error && <div className="authx__error" role="alert"><AlertCircle size={15} aria-hidden="true" /><span>{error}</span></div>}
          {wantsCopy && info.allowClone ? (
            <>
              <button type="button" className="btn btn--primary authx__submit" disabled={!!busy} onClick={() => void copy()}><Copy size={15} aria-hidden="true" />{busy === "copy" ? "Copying…" : "Copy to my account"}</button>
              <button type="button" className="btn authx__submit" disabled={!!busy} onClick={() => void join()}>Just open it</button>
            </>
          ) : (
            <>
              <button type="button" className="btn btn--primary authx__submit" disabled={!!busy} onClick={() => void join()}>{busy === "join" ? "Opening…" : info.alreadyHasAccess ? "Open project" : "Join project"}</button>
              {info.allowClone && <button type="button" className="btn authx__submit" disabled={!!busy} onClick={() => void copy()}><Copy size={15} aria-hidden="true" />{busy === "copy" ? "Copying…" : "Copy to my account"}</button>}
            </>
          )}
        </div>
      )}
    </AuthShell>
  );
}
