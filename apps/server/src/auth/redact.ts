import type { MiddlewareHandler } from "hono";
import type { AuthService } from "./service";

/** ClientIdentity-shaped object (an actor / author / editor): the only place an `ip` field means "someone's address". */
const isIdentity = (o: Record<string, unknown>) => typeof o.name === "string" && typeof o.icon === "string" && typeof o.color === "string";

/** Remove `ip` from every identity-shaped object (copy-on-write). */
export function stripIps<T>(value: T): T {
  if (Array.isArray(value)) return value.map(stripIps) as T;
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(o)) {
      if (k === "ip" && isIdentity(o)) continue;
      out[k] = stripIps(v);
    }
    return out as T;
  }
  return value;
}

/** `SHOW_IPS`: hide other people's addresses in JSON responses from callers who may not see them (legacy rows still hold them). */
export function ipRedaction(auth: AuthService): MiddlewareHandler {
  return async (c, next) => {
    await next();
    if (auth.config.showIps === "everyone" || !c.req.path.startsWith("/api/") || c.req.path.startsWith("/api/auth/")) return;
    if (auth.canSeeIps(c.get("principal"))) return;
    const res = c.res;
    if (!res.headers.get("content-type")?.includes("application/json") || !res.body) return;
    const text = await res.clone().text();
    let json: unknown;
    try { json = JSON.parse(text); } catch { return; }
    const headers = new Headers(res.headers);
    headers.delete("content-length");
    c.res = new Response(JSON.stringify(stripIps(json)), { status: res.status, headers });
  };
}

/** Paths that carry a secret link token: `/api/shares/<token>/join`, `/api/invites/<token>[/register]` and the SPA pages `/s/<token>`, `/invite/<token>`. */
const TOKEN_PATHS: RegExp[] = [/^(\/api\/shares\/)[^/]+(\/join)$/, /^(\/api\/invites\/)[^/]+(\/register)?$/, /^(\/s\/)[^/]+()$/, /^(\/invite\/)[^/]+()$/];

/** The request path as it may appear in logs: link and invite tokens are replaced by `:token`. */
export function redactTokens(path: string): string {
  if (/tcp_[A-Za-z0-9_-]{20,}/.test(path)) path = path.replace(/tcp_[A-Za-z0-9_-]{20,}/g, "tcp_:token"); // (an API token pasted into a URL)
  for (const re of TOKEN_PATHS) if (re.test(path)) return path.replace(re, "$1:token$2");
  return path;
}
