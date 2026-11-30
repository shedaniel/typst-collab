import type { AuthConfig } from "./types";

const bool = (v: string | undefined, d: boolean) => (v === undefined || v === "" ? d : /^(1|true|yes|on)$/i.test(v));
const oneOf = <T extends string>(name: string, v: string | undefined, allowed: readonly T[], d: T): T => {
  if (v === undefined || v.trim() === "") return d;
  const x = v.trim().toLowerCase() as T;
  if (!allowed.includes(x)) throw new Error(`Invalid ${name}: "${v}" (expected ${allowed.join("|")})`);
  return x;
};

const posInt = (name: string, v: string | undefined, d: number) => {
  if (v === undefined || v === "") return d;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 10_000) throw new Error(`Invalid ${name}: ${v}`);
  return n;
};
/** Non-negative integer; 0 = unlimited. */
const limit = (name: string, v: string | undefined, d: number, max = 10_000_000) => {
  if (v === undefined || v === "") return d;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > max) throw new Error(`Invalid ${name}: ${v} (a whole number >= 0; 0 = unlimited)`);
  return n;
};

/** Whole number >= 1. */
const atLeastOne = (name: string, v: string | undefined, d: number) => {
  if (v === undefined || v === "") return d;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 100_000) throw new Error(`Invalid ${name}: ${v} (a whole number between 1 and 100000)`);
  return n;
};

export const USERNAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{1,31}$/;

export function loadAuthConfig(env: Record<string, string | undefined>): AuthConfig {
  const mode = oneOf("AUTH_MODE", env.AUTH_MODE, ["accounts", "none"] as const, "accounts");
  const adminUsername = (env.ADMIN_USERNAME || "admin").trim();
  if (!USERNAME_RE.test(adminUsername)) throw new Error(`Invalid ADMIN_USERNAME: "${adminUsername}" (2-32 chars: letters, digits, . _ -)`);
  const trustProxy = env.TRUST_PROXY === undefined || env.TRUST_PROXY === "" ? 0 : Number(env.TRUST_PROXY);
  if (!Number.isInteger(trustProxy) || trustProxy < 0 || trustProxy > 10) throw new Error(`Invalid TRUST_PROXY: ${env.TRUST_PROXY} (number of proxy hops, 0-10)`);
  const allowedOrigins = (env.ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean).map((o) => {
    try { return new URL(o).origin; } catch { throw new Error(`Invalid ALLOWED_ORIGINS entry: "${o}" (expected e.g. https://typst.example.com)`); }
  });
  return {
    mode,
    adminUsername,
    adminPassword: env.ADMIN_PASSWORD ? env.ADMIN_PASSWORD : null,
    registration: oneOf("REGISTRATION", env.REGISTRATION, ["closed", "invite", "open"] as const, "closed"),
    allowedOrigins,
    cookieSecure: oneOf("COOKIE_SECURE", env.COOKIE_SECURE, ["auto", "true", "false"] as const, "auto"),
    trustProxy,
    showIps: oneOf("SHOW_IPS", env.SHOW_IPS, ["everyone", "admins", "none"] as const, "everyone"),
    allowPrivateFetch: bool(env.ALLOW_PRIVATE_FETCH, mode === "none"),
    allowGuestEditLinks: bool(env.ALLOW_GUEST_EDIT_LINKS, true),
    guestExport: bool(env.GUEST_EXPORT, true),
    usersCanInvite: bool(env.USERS_CAN_INVITE, false),
    maxLinksPerProject: posInt("MAX_LINKS_PER_PROJECT", env.MAX_LINKS_PER_PROJECT, 20),
    maxTokensPerUser: posInt("MAX_TOKENS_PER_USER", env.MAX_TOKENS_PER_USER, 20),
    limits: {
      defaultUserStorageMb: limit("DEFAULT_USER_STORAGE_MB", env.DEFAULT_USER_STORAGE_MB, 1024),
      defaultUserMaxProjects: limit("DEFAULT_USER_MAX_PROJECTS", env.DEFAULT_USER_MAX_PROJECTS, 0),
      maxProjectMb: limit("MAX_PROJECT_MB", env.MAX_PROJECT_MB, 0),
      maxUploadMb: limit("MAX_UPLOAD_MB", env.MAX_UPLOAD_MB, 100),
      maxFilesPerProject: limit("MAX_FILES_PER_PROJECT", env.MAX_FILES_PER_PROJECT, 500),
      maxDocMb: limit("MAX_DOC_MB", env.MAX_DOC_MB, 64),
      maxCompilesPerUser: limit("MAX_COMPILES_PER_USER", env.MAX_COMPILES_PER_USER, 2),
      maxLspPerUser: limit("MAX_LSP_PER_USER", env.MAX_LSP_PER_USER, 4),
      maxWsPerIp: limit("MAX_WS_PER_IP", env.MAX_WS_PER_IP, 40),
      rateLimitApiPerMin: limit("RATE_LIMIT_API_PER_MIN", env.RATE_LIMIT_API_PER_MIN, 600),
      rateLimitHeavyPerMin: limit("RATE_LIMIT_HEAVY_PER_MIN", env.RATE_LIMIT_HEAVY_PER_MIN, 30),
      rateLimitMcpPerMin: limit("RATE_LIMIT_MCP_PER_MIN", env.RATE_LIMIT_MCP_PER_MIN, 300),
      loginMaxPerUser: atLeastOne("LOGIN_MAX_PER_USER", env.LOGIN_MAX_PER_USER, 10),
      loginMaxPerIp: atLeastOne("LOGIN_MAX_PER_IP", env.LOGIN_MAX_PER_IP, 60),
      rateLimitShareResolvePerMin: limit("RATE_LIMIT_SHARE_RESOLVE_PER_MIN", env.RATE_LIMIT_SHARE_RESOLVE_PER_MIN, 30),
      rateLimitInviteInfoPerMin: limit("RATE_LIMIT_INVITE_INFO_PER_MIN", env.RATE_LIMIT_INVITE_INFO_PER_MIN, 30),
      rateLimitRegisterPerHour: limit("RATE_LIMIT_REGISTER_PER_HOUR", env.RATE_LIMIT_REGISTER_PER_HOUR, 10),
      rateLimitLookupPerMin: limit("RATE_LIMIT_LOOKUP_PER_MIN", env.RATE_LIMIT_LOOKUP_PER_MIN, 60),
    },
    hashCost: { memoryCost: 19456, timeCost: 2 },
  };
}
