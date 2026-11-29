import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Info, LinkIcon } from "lucide-react";
import type { InviteLookup } from "@typst-collab/shared";
import { BootScreen } from "~/app/BootScreen";
import { useAuth } from "~/lib/auth";
import { absoluteTime } from "~/lib/time";
import { AuthShell } from "./AuthShell";
import { NoticeScreen } from "./AccessScreens";
import { RegisterForm } from "./RegisterForm";
import { roleLabel } from "./share";
import { publicApi } from "./authApi";
import { invalidInviteCopy } from "./register";
import { describeEntryError } from "./shareEntry";

/** `/invite/:token`: someone invited you. Creates the account, signs you in, and drops you into the project if the invite carried one. */
export function InvitePage({ token }: { token: string }) {
  const me = useAuth((s) => s.me);
  const [state, setState] = useState<{ s: "loading" } | { s: "done"; r: InviteLookup } | { s: "error"; e: unknown }>({ s: "loading" });
  useEffect(() => {
    let live = true;
    publicApi.invite(token).then((r) => { if (live) setState({ s: "done", r }); }, (e) => { if (live) setState({ s: "error", e }); });
    return () => { live = false; };
  }, [token]);
  useEffect(() => { document.title = "Join · Typst Collab"; }, []);

  if (state.s === "loading") return <BootScreen label="Opening the invite" />;
  if (state.s === "error") { const d = describeEntryError(state.e); return <NoticeScreen title={d.title} lead={d.lead} actions={<button type="button" className="btn btn--primary" onClick={() => location.reload()}>Try again</button>} />; }
  const r = state.r;
  if (!r.valid) {
    const c = invalidInviteCopy(r.reason);
    return <NoticeScreen title={c.title} lead={c.lead} glyph={<LinkIcon size={28} strokeWidth={1.5} className="authx__glyph" aria-hidden="true" />} actions={<Link to="/login" className="btn">Sign in</Link>} />;
  }
  const who = r.inviterName ? `${r.inviterName} invited you` : "You are invited";
  return (
    <AuthShell
      title="Create your account"
      lead={<>{who} to Typst Collab{r.kind === "admin" ? " as an administrator" : ""}.{r.project ? <> You will join <b>{r.project.name}</b>{r.projectRole ? <> as {roleLabel(r.projectRole).toLowerCase() === "editor" ? "an" : "a"} {roleLabel(r.projectRole).toLowerCase()}</> : null}.</> : null}</>}
      footer={<>Already have an account? <Link to="/login" className="authx__link">Sign in</Link></>}
    >
      {r.note && <div className="authx__note"><Info size={15} aria-hidden="true" /><span>“{r.note}”</span></div>}
      {me && <div className="authx__note authx__note--warn" role="status"><Info size={15} aria-hidden="true" /><span>You are signed in as {me.user.displayName}. Creating this account signs you in as the new one.</span></div>}
      <RegisterForm inviteToken={token} onRegistered={(x) => location.assign(x.joinedProject ? `/p/${x.joinedProject.id}` : "/")} />
      <p className="authx__small">This invite works once and expires {absoluteTime(r.expiresAt)}.</p>
    </AuthShell>
  );
}
