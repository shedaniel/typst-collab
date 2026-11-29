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

/** `POST /api/auth/login` and `GET /api/auth/me`. */
export interface AuthMe {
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
