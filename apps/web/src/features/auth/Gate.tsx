import { useEffect, type ReactNode } from "react";
import { Navigate, useLocation, useParams } from "react-router-dom";
import { BootScreen } from "~/app/BootScreen";
import { bootAuth, loginUrl, useAuth } from "~/lib/auth";
import { warmCompilerWhenIdle } from "~/features/preview/warm";

/** The server could not be asked: a retry, not a login page (and not a silent `none`). */
function BootError({ message }: { message: string | null }) {
  return (
    <div className="crash" role="alert">
      <h2 className="crash__title">Can’t reach the server</h2>
      <p className="crash__msg">{message ?? "No answer."}</p>
      <div className="crash__actions"><button type="button" className="btn btn--primary" onClick={() => void bootAuth()}>Try again</button></div>
    </div>
  );
}

/** Wraps the routes that need a session. `none` mode: always passes. Accounts: sign in, then the forced password screen, then the page. */
export function Gate({ children }: { children: ReactNode }) {
  const { boot, mode, me, guest, error } = useAuth();
  const loc = useLocation();
  const { projectId } = useParams();
  const ready = boot === "ready" && (mode === "none" || !!guest || (!!me && !me.mustChangePassword && !me.setupRequired));
  useEffect(() => { if (ready) warmCompilerWhenIdle(); }, [ready]);
  if (boot === "loading") return <BootScreen label="Starting" />;
  if (boot === "error") return <BootError message={error} />;
  if (mode === "none") return <>{children}</>;
  // a share-link guest sees their one project and nothing else (the project list is closed to them)
  if (guest) return projectId === guest.project.id ? <>{children}</> : <Navigate to={`/p/${guest.project.id}`} replace />;
  const here = loc.pathname + loc.search;
  if (!me) return <Navigate to={loginUrl(here)} replace />;
  if (me.mustChangePassword || me.setupRequired) return <Navigate to={`/setup?next=${encodeURIComponent(here)}`} replace />;
  return <>{children}</>;
}

/** `/login` and `/setup` exist only in accounts mode; in `none` mode they go home. */
export function AccountsOnly({ children }: { children: ReactNode }) {
  const { boot, mode, error } = useAuth();
  if (boot === "loading") return <BootScreen label="Starting" />;
  if (boot === "error") return <BootError message={error} />;
  if (mode === "none") return <Navigate to="/" replace />;
  return <>{children}</>;
}
