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
  /** argon2id cost (OWASP: 19 MiB, t=2). Lowered by tests only. */
  hashCost: { memoryCost: number; timeCost: number };
}

export type PrincipalKind = "anonymous" | "anonymous-none" | "user" | "guest" | "token";

/** Why an authenticated (or anonymous) caller may do nothing but fix their account. */
export type Restriction = "setup_required" | "password_change_required";

/** Who is calling. Resolved once per request (`AuthService.principalOf`) / websocket upgrade. */
export interface Principal {
  /** `anonymous-none` = AUTH_MODE=none (synthetic full rights); `anonymous` = no/invalid session in accounts mode. `guest`/`token` arrive with P2/P4 and never resolve yet. */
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
}

export type ProjectAction = "project:read" | "project:comment" | "project:edit" | "project:manage" | "project:delete" | "project:transfer";
export type Action = "authenticated" | "project:create" | "admin" | ProjectAction;
export interface Resource { projectId?: string }

export type Decision =
  | { ok: true; role?: ProjectRole; viaAdmin?: boolean }
  | { ok: false; status: 401 | 403 | 404; code: string; message: string };
