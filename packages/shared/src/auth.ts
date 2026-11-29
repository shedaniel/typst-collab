/**
 * Accounts / authorization contract shared by server and web (see docs/AUTH.md and its API appendix).
 * Everything here is plain JSON that crosses the wire.
 */

export type AuthMode = "accounts" | "none";
export type RegistrationMode = "closed" | "invite" | "open";
export type ShowIps = "everyone" | "admins" | "none";
/** Instance-wide role of an account. */
export type InstanceRole = "admin" | "user";
/** Role on one project (strongest of: ownership, membership). `owner` also covers an admin acting on someone else's project. */
export type ProjectRole = "owner" | "editor" | "commenter" | "viewer";
/** Roles a member (not the owner) can hold. */
export type MemberRole = "editor" | "commenter" | "viewer";

/** `GET /api/auth/config` (public). */
export interface AuthConfigInfo {
  mode: AuthMode;
  registration: RegistrationMode;
  /** The instance still has the default admin password: only login / change-password / logout are allowed. */
  setupRequired: boolean;
  guestEditLinks: boolean;
  /** Guests of share links may export (PDF/PNG/ZIP). */
  guestExport: boolean;
  /** Non-admin users may create invites (`registration` is not `closed`). */
  usersCanInvite: boolean;
  showIps: ShowIps;
  version: string;
}

/** An account as the API shows it (never contains secrets). */
export interface AuthUser {
  id: string;
  username: string;
  displayName: string;
  role: InstanceRole;
  icon: string;
  color: string;
  mustChangePassword: boolean;
  createdAt: number;
  lastLoginAt: number | null;
}

/** `POST /api/auth/login` and `GET /api/auth/me` (signed-in account). */
export interface AuthMe {
  kind?: "user";
  user: AuthUser;
  /** This user has to choose a new password before anything else works. */
  mustChangePassword: boolean;
  /** The whole instance is in setup state (default admin password not changed yet). */
  setupRequired: boolean;
}

/** An account as the admin API shows it (`/api/admin/users`). */
export interface AdminUser extends AuthUser {
  disabled: boolean;
  /** Number of projects the account owns. */
  projectCount: number;
  /** Per-user overrides (placeholders until quotas land in P3); null = instance default. */
  storageQuotaBytes: number | null;
  maxProjects: number | null;
}

/** `GET /api/auth/me` for a share-link guest. */
export interface GuestMe {
  kind: "guest";
  project: { id: string; name: string };
  role: MemberRole;
  linkId: string;
  /** Display name, icon and colour of this guest (stable for the session). */
  name: string;
  icon: string;
  color: string;
  authorId: string;
  /** Put this into the `author` of messages you write yourself (REST does it for you): it is what makes a guest comment editable by its author. */
  sessionId: string;
  allowClone: boolean;
  /** Sign in to keep working with an account (the link may require one for others). */
  setupRequired: boolean;
}

export type SharePreset = "1h" | "1d" | "7d" | "30d" | "never";

/** A share link as the owner sees it (the token itself is only returned on creation). */
export interface ShareLinkInfo {
  id: string;
  label: string | null;
  role: MemberRole;
  requireAccount: boolean;
  allowClone: boolean;
  createdAt: number;
  expiresAt: number | null;
  maxUses: number | null;
  useCount: number;
  lastUsedAt: number | null;
  revokedAt: number | null;
  status: "active" | "expired" | "revoked" | "exhausted";
  createdBy: { id: string; displayName: string } | null;
  /** Guest sessions currently bound to the link. */
  activeGuests: number;
}

/** `POST /api/shares/resolve` response. */
export interface ShareResolveInfo {
  project: { id: string; name: string; mainFile: string; fileCount: number; updatedAt: number };
  role: MemberRole;
  requireAccount: boolean;
  allowClone: boolean;
  label: string | null;
  /** The caller is signed in with an account. */
  signedIn: boolean;
  /** The caller's account already has at least this role on the project (no grant needed). */
  alreadyHasAccess: boolean;
}

export interface InviteInfo {
  id: string;
  kind: "user" | "admin";
  note: string | null;
  createdAt: number;
  expiresAt: number;
  createdBy: { id: string; displayName: string } | null;
  usedBy: { id: string; username: string } | null;
  usedAt: number | null;
  project: { id: string; name: string } | null;
  projectRole: MemberRole | null;
  status: "active" | "used" | "expired";
}

/** `GET /api/invites/:token` (public). */
export type InviteLookup =
  | { valid: true; kind: "user" | "admin"; inviterName: string | null; project: { id: string; name: string } | null; projectRole: MemberRole | null; note: string | null; expiresAt: number }
  | { valid: false; reason: "unknown" | "expired" | "used" | "closed" | "unavailable" };

export interface AdminSettings {
  registration: RegistrationMode;
  usersCanInvite: boolean;
  guestEditLinks: boolean;
  guestExport: boolean;
  maxLinksPerProject: number;
}

/** `GET /api/users/lookup?q=` */
export type UserLookupResult = UserRef[];

export interface AuthSessionInfo {
  /** Opaque, not secret; usable with `DELETE /api/auth/sessions/:id`. */
  id: string;
  current: boolean;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
  ip: string | null;
  userAgent: string | null;
}

/** `GET /api/projects/:id/access`. */
export interface ProjectAccess {
  role: ProjectRole;
  canEdit: boolean;
  canComment: boolean;
  /** rename, main file, members, delete, transfer */
  canManage: boolean;
  /** The caller is an instance admin looking at a project they neither own nor are a member of. */
  viaAdmin?: boolean;
}

export interface UserRef {
  id: string;
  username: string;
  displayName: string;
  icon: string;
  color: string;
}

export interface ProjectMember extends UserRef {
  role: MemberRole;
  /** May copy the project to their own account. */
  allowClone: boolean;
  addedBy: string | null;
  createdAt: number;
}

/** `GET /api/projects/:id/members` (owner/admin only). */
export interface ProjectMembers {
  owner: UserRef | null;
  members: ProjectMember[];
}

/**
 * Extra fields of project JSON in `accounts` mode (list, get, create, patch). Absent in `none` mode.
 */
export interface ProjectAuthFields {
  ownerId: string | null;
  ownerName: string | null;
  /** The caller's role on this project. */
  role: ProjectRole;
  /** Admin sees this project only because they are an admin (not owner, not member). */
  viaAdmin?: boolean;
}

/**
 * Yjs websocket, accounts mode, viewer/commenter connections: the server sends this y-protocols *auth* message
 * (outer message type 2, inner 0 = permission denied, then the reason string) right after connecting and whenever a
 * client write is dropped. Reason format: `read-only:<role>` (e.g. `read-only:viewer`).
 */
export const YJS_MSG_AUTH = 2;
export const YJS_READ_ONLY_PREFIX = "read-only:";
/** Websocket close codes the server uses for auth failures (Yjs and LSP sockets). */
export const WS_CLOSE = { unauthenticated: 4401, forbidden: 4403, notFound: 4404 } as const;
