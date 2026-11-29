import type { AuthConfig } from "./types";

const IP_RE = /^[0-9a-fA-F:.]{2,45}$/;
const cleanIp = (ip: string | null | undefined) => {
  const v = ip?.trim().replace(/^::ffff:/, "");
  return v && IP_RE.test(v) ? v : undefined;
};
const first = (v: string | null | undefined) => v?.split(",")[0]?.trim() || undefined;

type Trust = Pick<AuthConfig, "mode" | "trustProxy">;
const socketIp = (req: Request, server: unknown) => (server as { requestIP?: (r: Request) => { address: string } | null } | undefined)?.requestIP?.(req)?.address;

/**
 * Client address. `none` mode keeps the legacy behaviour (first `X-Forwarded-For` hop, `X-Real-IP`, socket: every header is
 * trusted, which is fine on a LAN). `accounts` mode trusts forwarding headers only as far as `TRUST_PROXY` hops: with N proxies the
 * client is the N-th entry from the right of `X-Forwarded-For` (anything to its left is attacker-controlled); 0 = socket only.
 */
export function clientIp(req: Request, server: unknown, trust: Trust): string | undefined {
  const sock = cleanIp(socketIp(req, server));
  if (trust.mode === "none") return cleanIp(first(req.headers.get("x-forwarded-for"))) ?? cleanIp(req.headers.get("x-real-ip")) ?? sock;
  if (trust.trustProxy <= 0) return sock;
  const chain = (req.headers.get("x-forwarded-for") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const fromChain = chain.length ? cleanIp(chain[Math.max(0, chain.length - trust.trustProxy)]) : undefined;
  return fromChain ?? cleanIp(req.headers.get("x-real-ip")) ?? sock;
}

/** `scheme://host` the browser used, as far as the proxy chain can be believed. */
function effective(req: Request, trustProxy: number) {
  const url = new URL(req.url);
  const host = (trustProxy > 0 ? first(req.headers.get("x-forwarded-host")) : undefined) ?? req.headers.get("host") ?? url.host;
  const proto = (trustProxy > 0 ? first(req.headers.get("x-forwarded-proto")) : undefined) ?? url.protocol.replace(":", "");
  return { host: host.toLowerCase(), proto: proto.toLowerCase() };
}

/** `scheme://host` the browser used (for building links in responses). */
export function requestOrigin(req: Request, trustProxy: number): string {
  const e = effective(req, trustProxy);
  return `${e.proto}://${e.host}`;
}

/** Was this request made over TLS (directly, via a trusted proxy header, or because PUBLIC_URL says https)? */
export function isHttps(req: Request, auth: AuthConfig, publicUrl: string | null): boolean {
  if (effective(req, auth.trustProxy).proto === "https") return true;
  return !!publicUrl && publicUrl.startsWith("https://") && new URL(publicUrl).host.toLowerCase() === effective(req, auth.trustProxy).host;
}

export function cookieSecure(req: Request, auth: AuthConfig, publicUrl: string | null): boolean {
  return auth.cookieSecure === "true" ? true : auth.cookieSecure === "false" ? false : isHttps(req, auth, publicUrl);
}

/**
 * May a browser page from `origin` talk to this server with credentials? Same origin (host must match the request's; the scheme
 * only when no proxy is trusted, because TLS is usually terminated in front of us), PUBLIC_URL, or `ALLOWED_ORIGINS`.
 */
export function originAllowed(origin: string, req: Request, auth: AuthConfig, publicUrl: string | null): boolean {
  let o: URL;
  try { o = new URL(origin); } catch { return false; } // also rejects "null"
  if (o.origin === "null" || (o.protocol !== "http:" && o.protocol !== "https:")) return false;
  if (auth.allowedOrigins.includes(o.origin)) return true;
  if (publicUrl && new URL(publicUrl).origin === o.origin) return true;
  const e = effective(req, auth.trustProxy);
  return o.host.toLowerCase() === e.host && (auth.trustProxy > 0 || o.protocol === `${e.proto}:`);
}

export const isMutating = (method: string) => !["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase());
