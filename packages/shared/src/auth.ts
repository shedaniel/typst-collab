/**
 * Accounts / authorization contract shared by server and web (see docs/AUTH.md and its API appendix).
 * Everything here is plain JSON that crosses the wire.
 */

export type AuthMode = "accounts" | "none";
export type RegistrationMode = "closed" | "invite" | "open";
export type ShowIps = "everyone" | "admins" | "none";
/** Instance-wide role of an account. */
export type InstanceRole = "admin" | "user";
/**
 * Role on one project (strongest of: ownership, membership). `owner` also covers an admin acting on someone else's project.
 * `manager` (shown as "Admin" in the project's People list) = everything an editor can, plus managing sharing and the project's settings.
 */
export type ProjectRole = "owner" | "manager" | "editor" | "commenter" | "viewer";
/** Roles a member (not the owner) can hold. */
export type MemberRole = "manager" | "editor" | "commenter" | "viewer";
/** Roles a share link (and so a guest session) can grant: never `manager`. */
export type LinkRole = "editor" | "commenter" | "viewer";

/** Strength of a role (higher = more rights): viewer < commenter < editor < manager < owner. */
export const PROJECT_ROLE_RANK: Readonly<Record<ProjectRole, number>> = { viewer: 1, commenter: 2, editor: 3, manager: 4, owner: 5 };
/** Is `role` at least as strong as `min`? */
export const roleAtLeast = (role: ProjectRole | null | undefined, min: ProjectRole): boolean => !!role && PROJECT_ROLE_RANK[role] >= PROJECT_ROLE_RANK[min];
/** What the People list calls each role. */
export const PROJECT_ROLE_LABEL: Readonly<Record<ProjectRole, string>> = { viewer: "Viewer", commenter: "Commenter", editor: "Editor", manager: "Admin", owner: "Owner" };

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

export type QuotaLevel = "ok" | "soft" | "hard";

/** Limits that apply to one project right now (bytes; null = unlimited). */
export interface EffectiveLimits {
  maxUploadBytes: number | null;
  maxFilesPerProject: number | null;
  maxProjectBytes: number | null;
  /** Text bytes of one live document. */
  maxDocBytes: number | null;
}

/** `GET /api/account/usage` */
export interface AccountUsage {
  usedBytes: number;
  /** null = unlimited (admins, or an instance without a default). */
  limitBytes: number | null;
  /** `soft`: >= 100 % (uploads, imports, copies, new projects refused). `hard`: >= 110 % (edits that add content are refused too). */
  level: QuotaLevel;
  projects: { count: number; max: number | null };
  byProject: { id: string; name: string; bytes: number }[];
  limits: EffectiveLimits;
}

/** `GET /api/projects/:id/usage` (owner or admin) */
export interface ProjectUsageInfo {
  projectId: string;
  assetBytes: number;
  textBytes: number;
  versionBytes: number;
  totalBytes: number;
  fileCount: number;
  updatedAt: number;
  limits: EffectiveLimits;
  /** `versionBytes` = `snapshotBytes` + `onlyInVersions.bytes`: stored snapshots plus blobs (e.g. deleted big assets) that only versions still reference. Delete versions (`DELETE .../versions/:vid`, `POST .../versions/prune`) to free them. */
  versions: { count: number; snapshotBytes: number; onlyInVersions: { blobs: number; bytes: number } };
  /** The owner's storage (everything this project's edits are charged to). */
  owner: { id: string; displayName: string; usedBytes: number; limitBytes: number | null; level: QuotaLevel } | null;
}

/** `GET /api/admin/projects` rows. */
export interface AdminProjectRow {
  id: string;
  name: string;
  ownerId: string | null;
  ownerName: string | null;
  createdAt: number;
  /** Last activity (last edit). */
  updatedAt: number;
  fileCount: number;
  assetBytes: number;
  textBytes: number;
  versionBytes: number;
  totalBytes: number;
  memberCount: number;
  /** Active share links. */
  linkCount: number;
}

/** `GET /api/admin/audit` entries. */
export interface AuditEntryInfo {
  id: number;
  at: number;
  kind: string;
  actor: { id: string; username: string; displayName: string } | null;
  actorIp: string | null;
  /** The raw target: a username (user events), a project id (project events), a token id, ... */
  target: string | null;
  /** What `target` is: resolved at read time (always present from the server; optional in the type so older fixtures still compile). */
  targetKind?: "user" | "project" | "token" | "other" | null;
  /** `targetKind` user: the account (null once it was deleted). */
  targetUser?: { id: string; username: string; displayName: string } | null;
  /** `targetKind` project: its current name, null if the project was deleted. */
  projectName?: string | null;
  /** Names of the other project ids in `detail` (`to`, `projectId`), null for deleted ones. */
  detailProjects?: Record<string, string | null>;
  detail: Record<string, unknown> | null;
}

/** An account as the admin API shows it (`/api/admin/users`). */
export interface AdminUser extends AuthUser {
  disabled: boolean;
  /** Number of projects the account owns. */
  projectCount: number;
  /** Per-user overrides; null = instance default, 0 = unlimited. */
  storageQuotaBytes: number | null;
  /** The same override in MiB (what `PATCH` takes as `storageQuotaMb`). */
  storageQuotaMb: number | null;
  maxProjects: number | null;
  /** What is charged to the account now (everything it owns) and the limits in force (null = unlimited). */
  usedBytes: number;
  effectiveStorageBytes: number | null;
  effectiveMaxProjects: number | null;
}

/** `GET /api/auth/me` for a share-link guest. */
export interface GuestMe {
  kind: "guest";
  project: { id: string; name: string };
  role: LinkRole;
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
  role: LinkRole;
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
  role: LinkRole;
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

/** Instance-wide limits (MiB / counts; `0` = unlimited). Env defaults, overridable by admins at runtime. */
export interface AdminLimitSettings {
  defaultUserStorageMb: number;
  defaultUserMaxProjects: number;
  maxProjectMb: number;
  maxUploadMb: number;
  maxFilesPerProject: number;
  maxDocMb: number;
  maxCompilesPerUser: number;
  maxLspPerUser: number;
  maxWsPerIp: number;
}

export interface AdminSettings extends AdminLimitSettings {
  registration: RegistrationMode;
  usersCanInvite: boolean;
  guestEditLinks: boolean;
  guestExport: boolean;
  maxLinksPerProject: number;
}

/** `GET` / `PATCH /api/admin/settings`: the effective values, the environment-derived defaults, and the keys whose effective value differs from its default ("custom"). */
export interface AdminSettingsInfo extends AdminSettings {
  defaults: AdminSettings;
  overridden: (keyof AdminSettings)[];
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
/** The project OWNER's storage level (their quota is what collaborators' uploads and edits are charged to). `warn` from 80 %, `full` at 100 % (uploads, imports, copies refused), `over` at 110 % (text edits refused too). */
export type ProjectQuotaLevelName = "ok" | "warn" | "full" | "over";
export interface ProjectQuotaLevel {
  level: ProjectQuotaLevelName;
  ownerName: string;
  /** Only for the owner and instance admins; collaborators get just the level. */
  usedBytes?: number;
  limitBytes?: number;
}

export interface ProjectAccess {
  role: ProjectRole;
  canEdit: boolean;
  canComment: boolean;
  /** Sharing (members, share links, invites), rename, main file, deleting versions: owners, admins and managers. */
  canManage: boolean;
  /** Delete the project: owners and instance admins only. */
  canDelete: boolean;
  /** Transfer ownership: owners and instance admins only. */
  canTransfer: boolean;
  /** "Copy to my account" is allowed: always for owners/admins, for members by their `allowClone` flag, for guests by the link's `allow_clone` (they still need an account to do it). */
  canClone: boolean;
  /** The caller is an instance admin looking at a project they neither own nor are a member of. */
  viaAdmin?: boolean;
  /** `accounts` mode, owner with a storage limit only (absent: `none` mode, admin-owned or unlimited). */
  quotaLevel?: ProjectQuotaLevel;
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
  /** `GET .../members` only: may the caller change this member's role / clone flag (never their own, never above their own level)? */
  canChange?: boolean;
  /** `GET .../members` only: may the caller remove this member? */
  canRemove?: boolean;
}

/** `GET /api/projects/:id/members` (owners, admins and managers). */
export interface ProjectMembers {
  owner: UserRef | null;
  members: ProjectMember[];
  /** May the caller add members and change roles (the rules per row are `canChange` / `canRemove`)? */
  canManageMembers?: boolean;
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
/**
 * Websocket close codes. 4429 = a per-user / per-address cap (MAX_LSP_PER_USER, MAX_WS_PER_IP) is full: that caller should stop opening more.
 * 1013 = the server as a whole is full (LSP_MAX_SESSIONS): retry later with backoff. 4408 = the peer does not read (WS_MAX_BUFFERED_MB).
 */
export const WS_CLOSE = { unauthenticated: 4401, forbidden: 4403, notFound: 4404, tooManyConnections: 4429, slowConsumer: 4408, serverBusy: 1013 } as const;

export type TokenScope = "read" | "write";

/** An API token for MCP agents (the secret itself is shown once, at creation). */
export interface ApiTokenInfo {
  id: string;
  /** 1-40 characters; the agent shows up as "<label> (agent)". */
  label: string;
  scope: TokenScope;
  projectId: string | null;
  projectName: string | null;
  createdAt: number;
  expiresAt: number | null;
  lastUsedAt: number | null;
  lastUsedIp: string | null;
  revokedAt: number | null;
  status: "active" | "expired" | "revoked";
}
export interface AdminTokenInfo extends ApiTokenInfo { userId: string; username: string; displayName: string }


/** One author of a project's text (`GET /api/projects/:id/authors`). Author ids are the ones of the `authors` map: `u:<userId>`, `h:<random>`, `g:<linkId>:<name>`, `agent:...`, `n:<name>` (older, name-keyed), plus the synthetic `~server` and `~unknown`. */
export interface ProjectAuthor {
  id: string;
  name: string;
  icon: string;
  color: string;
  /** `account`: a signed-in person (`u:<id>`, can never be re-assigned); `human`: an older browser / anonymous identity; `guest`: a share-link guest; `agent`: an MCP agent (never re-assignable); `server`: text written before tracking or by the server; `unknown`: no usable record. */
  kind: "human" | "account" | "agent" | "guest" | "server" | "unknown";
  /** `account`: the user. */
  userId?: string;
  /** `agent`: the person it works for. */
  ownerName?: string;
  lastSeenAt?: number;
}

/** A non-destructive re-assignment of old authorship: text of `fromId` is shown (and counted) as written by the target. Exactly one of `toUserId` / `toAuthorId`. */
export interface ProjectAuthorAlias {
  fromId: string;
  toUserId?: string;
  toAuthorId?: string;
  /** The target resolved now (a user's CURRENT name, icon and colour). */
  toName?: string;
  toIcon?: string;
  toColor?: string;
  createdBy: string | null;
  createdAt: number;
}

export interface ProjectAuthors {
  authors: ProjectAuthor[];
  aliases: ProjectAuthorAlias[];
}
