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
    hashCost: { memoryCost: 19456, timeCost: 2 },
  };
}
