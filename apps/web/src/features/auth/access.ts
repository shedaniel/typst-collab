import { create } from "zustand";
import type { ProjectAccess, ProjectRole } from "@typst-collab/shared";
import { isAccounts } from "~/lib/auth";
import { toast } from "~/lib/toasts";

/**
 * What the signed-in user may do in the open project. The default is "everything" (`none` mode and anything that has not been
 * asked yet), so the app is unchanged without accounts. In accounts mode `GET /api/projects/:id/access` fills it, and the Yjs socket
 * can take edit rights away at any time (`denied`).
 */
export interface AccessState {
  projectId: string | null;
  role: ProjectRole;
  canEdit: boolean;
  canComment: boolean;
  canManage: boolean;
  /** "Copy to my account" is allowed (owners/admins always, members by their flag). */
  canClone: boolean;
  viaAdmin: boolean;
  /** The server dropped our writes: `read-only:<role>` seen on the socket. */
  denied: "viewer" | "commenter" | null;
  /** The socket was closed with an auth code and will not reconnect. */
  lost: 4401 | 4403 | 4404 | null;
  set(a: Partial<Omit<AccessState, "set">>): void;
}

export const FULL_ACCESS = { role: "owner" as ProjectRole, canEdit: true, canComment: true, canManage: true, canClone: false, viaAdmin: false, denied: null, lost: null };

export const useAccess = create<AccessState>((set) => ({ projectId: null, ...FULL_ACCESS, set: (a) => set(a) }));

export function applyAccess(projectId: string, a: ProjectAccess | null) {
  useAccess.setState(a
    ? { projectId, role: a.role, canEdit: a.canEdit, canComment: a.canComment, canManage: a.canManage, canClone: !!a.canClone, viaAdmin: !!a.viaAdmin, denied: null, lost: null }
    : { projectId, ...FULL_ACCESS });
}

export interface Can { canEdit: boolean; canComment: boolean; canManage: boolean; role: ProjectRole; viaAdmin: boolean; readOnly: boolean; lost: AccessState["lost"] }

/** Effective rights: the role from the access call, minus anything the server has already refused. */
export function useCan(): Can {
  const s = useAccess();
  const canEdit = s.canEdit && s.denied === null;
  return { canEdit, canComment: s.canComment, canManage: s.canManage, role: s.role, viaAdmin: s.viaAdmin, readOnly: !canEdit, lost: s.lost };
}

export const canEditNow = () => { const s = useAccess.getState(); return s.canEdit && s.denied === null; };
export const canCommentNow = () => useAccess.getState().canComment;
/** A commenter comments through REST: its Y.Doc is read-only. */
export const commentsViaRest = () => isAccounts() && !canEditNow() && canCommentNow();

let lastNotice = 0;
/** One short explanation when something tries to change a read-only project. */
export function noteReadOnly(what = "change this project") {
  const now = Date.now();
  if (now - lastNotice < 4000) return;
  lastNotice = now;
  const s = useAccess.getState();
  toast.info("View only", s.role === "commenter" ? `You can comment here, but not ${what}.` : `You can read this project but not ${what}.`);
}

/** Load the rights for a project (accounts mode); in `none` mode this is a no-op with full rights. */
export async function loadAccess(projectId: string, fetcher: (id: string) => Promise<ProjectAccess>): Promise<ProjectAccess | null> {
  if (!isAccounts()) { applyAccess(projectId, null); return null; }
  const a = await fetcher(projectId);
  applyAccess(projectId, a);
  return a;
}
