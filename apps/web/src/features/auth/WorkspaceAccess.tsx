import { useEffect, useRef } from "react";
import { Eye, MessageSquare, ShieldAlert, UserCog } from "lucide-react";
import type { CollabSession } from "~/features/collab/session";
import { useConnection } from "~/features/collab/hooks";
import { Tip } from "~/ui/Tooltip";
import { endGuestSession, isAccounts, useAuth } from "~/lib/auth";
import { useStorageNotice } from "./storageNotice";
import { authApi } from "./authApi";
import { noteReadOnly, refreshAccess, useAccess, useCan } from "./access";
import { YJS_READ_ONLY_PREFIX } from "@typst-collab/shared";

/** Feeds the socket's verdicts into the access store, and raises a notice when something wrote locally despite being read-only. */
export function useWorkspaceAccess(session: CollabSession) {
  const { denied, closed, closedReason, status } = useConnection(session);
  // the existing refetch trigger: a (re)connect re-reads the rights and the owner's storage level
  const wasUp = useRef(false);
  useEffect(() => { if (status === "connected") { if (wasUp.current) void refreshAccess(authApi.access); wasUp.current = true; } }, [status]);
  useEffect(() => {
    if (!isAccounts()) return;
    const role = denied?.startsWith(YJS_READ_ONLY_PREFIX) ? denied.slice(YJS_READ_ONLY_PREFIX.length) : null;
    useAccess.setState({ denied: role === "viewer" || role === "commenter" ? role : null });
  }, [denied]);
  // a limit made the server refuse an edit (it reverts it): say so (the banner and the status bar read this)
  useEffect(() => session.onDenied((r) => { if (isAccounts()) useStorageNotice.getState().droppedBy(r); }), [session]);
  useEffect(() => {
    if (closed === 4401 || closed === 4403 || closed === 4404) {
      useAccess.setState({ lost: closed });
      endGuestSession(closedReason); // a guest has no sign-in page: the screen says what happened to the link
    }
  }, [closed, closedReason]);
  // the safety net: a local change to the shared document while read-only will be dropped by the server, so say so
  useEffect(() => {
    if (!isAccounts()) return;
    const onUpdate = (_u: Uint8Array, origin: unknown) => {
      if (origin === session.provider || origin === "authorship") return;
      const s = useAccess.getState();
      if (!s.canEdit || s.denied) noteReadOnly("save changes to the text");
    };
    session.doc.on("update", onUpdate);
    return () => session.doc.off("update", onUpdate);
  }, [session]);
}

/** "View only" / "Comment only" in the header, with the reason on hover. */
export function ReadOnlyChip() {
  const { canEdit, role, viaAdmin } = useCan();
  if (canEdit) return null;
  const comment = role === "commenter";
  return (
    <Tip label={comment ? "Comment only" : "View only"} desc={comment ? "You can read, comment and suggest. The text is read-only." : "You can read and export this project. Ask the owner for edit access."} side="bottom">
      <span className={`rochip${comment ? " rochip--comment" : ""}`} role="status">{comment ? <MessageSquare size={12} aria-hidden="true" /> : <Eye size={12} aria-hidden="true" />}{comment ? "Comment only" : "View only"}{viaAdmin ? "" : ""}</span>
    </Tip>
  );
}

/** A project admin (role `manager`) sees what they are in the header; the instance administrator has the banner instead. */
export function ProjectAdminChip() {
  const accounts = useAuth((s) => s.mode === "accounts" && !s.guest);
  const role = useAccess((a) => a.role);
  const viaAdmin = useAccess((a) => a.viaAdmin);
  if (!accounts || role !== "manager" || viaAdmin) return null;
  return <Tip label="Project admin" desc="Can manage sharing, but cannot delete or transfer the project." side="bottom"><span className="rolechip rolechip--manager" role="status"><UserCog size={11} aria-hidden="true" />Admin</span></Tip>;
}

/** Edit rights were taken away while the project was open: say what happened, and that nothing typed was discarded. */
export function DowngradeBanner() {
  const denied = useAccess((s) => s.denied);
  const canEditRole = useAccess((s) => s.canEdit);
  if (!denied || !canEditRole) return null; // from the start read-only roles do not need this banner
  return (
    <div className="banner banner--off" role="alert">
      <ShieldAlert size={14} aria-hidden="true" /> <strong>You no longer have edit access.</strong> The text is now read-only. Anything you typed in the last few seconds may not have been saved: copy it before you leave this page.
    </div>
  );
}
