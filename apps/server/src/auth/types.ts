import type { AuthMode, ClientIdentity, InstanceRole, ProjectRole, RegistrationMode, ShowIps } from "@typst-collab/shared";

export type { AuthMode, InstanceRole, ProjectRole, RegistrationMode, ShowIps };

/** Auth part of `AppConfig` (env: see `loadAuthConfig`). */
export interface AuthConfig {
  mode: AuthMode;
  adminUsername: string;
  /** null = use the well-known default (`admin`) and force a change on first login. */
  adminPassword: string | null;
  registration: RegistrationMode;
  /** Extra browser origins (besides the page's own and PUBLIC_URL) allowed for CORS / mutating requests / websockets. */
  allowedOrigins: string[];
  cookieSecure: "auto" | "true" | "false";
  /** Number of reverse proxies in front of the server (`X-Forwarded-*` trust). Ignored in `none` mode (legacy: first hop). */
  trustProxy: number;
  showIps: ShowIps;
  /** MCP `upload_asset` URL fetch may reach private/LAN ranges. Loopback, link-local and metadata stay blocked always. */
  allowPrivateFetch: boolean;
  allowGuestEditLinks: boolean;
  /** Guests of share links may export (env GUEST_EXPORT, default true). Admin setting `guest_export` overrides. */
  guestExport: boolean;
  /** Users (not only admins) may create invites (env USERS_CAN_INVITE, default false). Admin setting overrides. */
  usersCanInvite: boolean;
  /** Active share links per project (env MAX_LINKS_PER_PROJECT, default 20). */
  maxLinksPerProject: number;
  /** Active API tokens per account (env MAX_TOKENS_PER_USER, default 20). */
  maxTokensPerUser: number;
  /** Quotas and limits (docs/AUTH.md section 10). `0` = unlimited. Admin settings override the defaults at runtime. */
  limits: LimitsConfig;
  /** argon2id cost (OWASP: 19 MiB, t=2). Lowered by tests only. */
  hashCost: { memoryCost: number; timeCost: number };
}

export type { MemberRole } from "@typst-collab/shared";
export type PrincipalKind = "anonymous" | "anonymous-none" | "user" | "guest" | "token";

/** Why an authenticated (or anonymous) caller may do nothing but fix their account. */
export type Restriction = "setup_required" | "password_change_required";

/** Who is calling. Resolved once per request (`AuthService.principalOf`) / websocket upgrade. */
export interface Principal {
  /** `anonymous-none` = AUTH_MODE=none (synthetic full rights); `anonymous` = no/invalid session in accounts mode. `guest` = share-link session (P2); `token` arrives with P4 and never resolves yet. */
  kind: PrincipalKind;
  userId?: string;
  username?: string;
  /** Instance role; null when not an account. */
  role: InstanceRole | null;
  isAdmin: boolean;
  /** Display name (also `identity.name`). */
  name: string;
  /** Real client address (rate limits, audit). Not necessarily shown to others: see `identity.ip`. */
  ip?: string;
  /** The server-stamped identity used as `actor` for store writes and awareness. */
  identity: ClientIdentity;
  /** `sessions.id_hash` of the session that authenticated this principal (re-validation of long-lived connections). */
  sessionKey?: string;
  restricted?: Restriction;
  /** API tokens (kind `token`, `/mcp` only): the token id, its scope, an optional single-project restriction and why a presented token was refused. */
  tokenId?: string;
  tokenScope?: "read" | "write";
  tokenProjectId?: string | null;
  tokenError?: "invalid_token";
  /** Share-link guests: the link, its project and the role it grants. */
  linkId?: string;
  linkProjectId?: string;
  linkRole?: import("@typst-collab/shared").LinkRole;
  /** Guest: the link allows copying the project (to an account). */
  allowClone?: boolean;
}

/**
 * What a role may do on a project: `project:manage` = sharing (members, links, invites), rename, main file, deleting versions (managers and owners);
 * `project:own` = delete, transfer, storage/usage (owners and instance admins only).
 */
export type ProjectAction = "project:read" | "project:comment" | "project:edit" | "project:manage" | "project:own";
export type Action = "authenticated" | "project:create" | "admin" | ProjectAction;
export interface Resource { projectId?: string }

export type Decision =
  | { ok: true; role?: ProjectRole; viaAdmin?: boolean }
  | { ok: false; status: 401 | 403 | 404; code: string; message: string };

export interface LimitsConfig {
  /** Storage per user in MiB (unique blobs + text + versions of everything they own). */
  defaultUserStorageMb: number;
  defaultUserMaxProjects: number;
  maxProjectMb: number;
  maxUploadMb: number;
  /** Text files + assets per project (folders and @preview packages do not count). */
  maxFilesPerProject: number;
  /** Live-document size per project (text bytes). */
  maxDocMb: number;
  maxCompilesPerUser: number;
  maxLspPerUser: number;
  maxWsPerIp: number;
  /** General API requests per minute per principal / expensive routes (compile, export, render) per minute. */
  rateLimitApiPerMin: number;
  rateLimitHeavyPerMin: number;
  /** `/mcp` requests per minute per API token (or per account when the cookie is used). */
  rateLimitMcpPerMin: number;
  /** Failed sign-ins per client address + username (then a progressive lock) / per client address, any username. Minimum 1. */
  loginMaxPerUser: number;
  loginMaxPerIp: number;
  /** Per-address limits of the public endpoints (0 = unlimited): share-link resolve + join, invite info, registration, user lookup (per account). */
  rateLimitShareResolvePerMin: number;
  rateLimitInviteInfoPerMin: number;
  rateLimitRegisterPerHour: number;
  rateLimitLookupPerMin: number;
}
