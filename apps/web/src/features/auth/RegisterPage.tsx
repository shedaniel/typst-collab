import { useEffect } from "react";
import { Link, Navigate, useSearchParams } from "react-router-dom";
import { safeNext, useAuth } from "~/lib/auth";
import { AuthShell } from "./AuthShell";
import { NoticeScreen } from "./AccessScreens";
import { RegisterForm } from "./RegisterForm";

/** `/register`: self-service accounts, only while the administrator allows them (`registration: open`). */
export function RegisterPage() {
  const [params] = useSearchParams();
  const next = safeNext(params.get("next"));
  const registration = useAuth((s) => s.config?.registration ?? "closed");
  const me = useAuth((s) => s.me);
  useEffect(() => { document.title = "Create an account · Typst Collab"; }, []);
  if (me && !me.mustChangePassword && !me.setupRequired) return <Navigate to={next} replace />;
  if (registration !== "open") {
    return <NoticeScreen title="Registration is closed" lead={registration === "invite" ? "New accounts are created through an invite link. Ask someone on this server for one, or an administrator to add you." : "An administrator creates accounts on this server. Ask them to add you."} actions={<Link to="/login" className="btn btn--primary">Sign in</Link>} />;
  }
  return (
    <AuthShell title="Create an account" lead="Pick a username and a password. You can change your name and avatar afterwards." footer={<>Already have an account? <Link to={`/login?next=${encodeURIComponent(next)}`} className="authx__link">Sign in</Link></>}>
      <RegisterForm onRegistered={() => location.assign(next)} />
    </AuthShell>
  );
}
