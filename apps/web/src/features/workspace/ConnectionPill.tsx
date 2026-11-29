import { CloudOff, RefreshCw, Wifi } from "lucide-react";
import type { CollabSession } from "~/features/collab/session";
import { useConnection } from "~/features/collab/hooks";

/** Quiet when healthy; unmistakable when edits are not reaching the server. */
export function ConnectionPill({ session }: { session: CollabSession }) {
  const { status, synced, quiet } = useConnection(session);
  if (quiet) return <span className="conn conn--ok" title="Connected. Changes sync live."><Wifi size={13} aria-hidden="true" /><span className="conn__label">Live</span></span>; // a one-off 4408: reconnecting silently
  if (status === "connected" && synced) {
    return <span className="conn conn--ok" title="Connected. Changes sync live."><Wifi size={13} aria-hidden="true" /><span className="conn__label">Live</span></span>;
  }
  if (status === "disconnected") {
    return <span className="conn conn--off" role="status"><CloudOff size={13} aria-hidden="true" /><span className="conn__label">Offline</span></span>;
  }
  return <span className="conn conn--wait" role="status"><RefreshCw size={13} className="spin" aria-hidden="true" /><span className="conn__label">{synced ? "Reconnecting" : "Connecting"}</span></span>;
}

export function ConnectionBanner({ session }: { session: CollabSession }) {
  const { status, closed, quiet } = useConnection(session);
  if (closed === 4429) {
    return (
      <div className="banner banner--off" role="alert">
        <CloudOff size={14} aria-hidden="true" /> <span><strong>Too many editor sessions: close a tab.</strong> Your network address has as many editor connections open as the server allows. Close a tab, then reconnect; what you type meanwhile is kept and syncs afterwards.</span>
        <button type="button" className="btn btn--sm banner__act" onClick={() => session.retry()}>Reconnect</button>
      </div>
    );
  }
  if (status === "connected" || quiet) return null;
  return (
    <div className={`banner banner--${status === "disconnected" ? "off" : "wait"}`} role="status">
      {status === "disconnected"
        ? <><CloudOff size={14} aria-hidden="true" /> <strong>You’re offline.</strong> Keep typing: your edits are kept in this tab and merge automatically when the connection returns.</>
        : <><RefreshCw size={14} className="spin" aria-hidden="true" /> Reconnecting to the server…</>}
    </div>
  );
}
