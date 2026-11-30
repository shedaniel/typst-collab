import type { ExportPurpose } from "./export-links";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Context, MiddlewareHandler } from "hono";
import { matchedRoutes } from "hono/route";
import { RateLimitedError } from "../core/errors";
import { log } from "../core/log";
import { hasSessionCookie, sessionCookie } from "./cookies";
import { isHttps, isMutating, originAllowed } from "./request";
import { pathParam, ROUTE_POLICY, routeKey } from "./policy";
import type { AuthService } from "./service";
import type { Principal } from "./types";

declare module "hono" {
  interface ContextVariableMap {
    principal: Principal;
  }
}

const serverOf = (c: Context) => (c.env as { server?: unknown } | undefined)?.server;
const err = (c: Context, status: 400 | 401 | 403 | 404 | 410 | 500, code: string, message: string) => c.json({ error: { code, message } }, status);

/** Resolve the principal once per request; (re)issue the session cookie when the session slid forward. */
export function principalMiddleware(auth: AuthService): MiddlewareHandler {
  return async (c, next) => {
    const p = auth.principalOf(c.req.raw, serverOf(c));
    c.set("principal", p);
    await next();
    const pending = auth.pendingCookie(c.req.raw);
    if (pending) c.res.headers.append("set-cookie", sessionCookie(pending.token, auth.secureCookies(c.req.raw), Math.max(0, Math.floor((pending.expiresAt - auth.now()) / 1000))));
  };
}

/**
 * `accounts` mode: mandatory Origin check on mutating requests and websocket upgrades (CSRF / cross-site websocket hijacking).
 *  - an `Origin` header must be the page's own origin, PUBLIC_URL or in ALLOWED_ORIGINS (`Origin: null` is refused);
 *  - without `Origin`, a request that carries a session cookie must at least be marked same-origin by the browser
 *    (`Sec-Fetch-Site: same-origin|none`); cookie-less non-browser clients (curl, scripts) may omit it.
 */
export function originMiddleware(auth: AuthService): MiddlewareHandler {
  return async (c, next) => {
    const req = c.req.raw;
    const isWs = req.headers.get("upgrade")?.toLowerCase() === "websocket";
    if (!isMutating(req.method) && !isWs) return next();
    const origin = req.headers.get("origin");
    if (origin !== null) {
      if (!originAllowed(origin, req, auth.config, auth.publicUrl)) return err(c, 403, "bad_origin", "Cross-origin request refused.");
    } else if (hasSessionCookie(req.headers.get("cookie")) && !/^Bearer\s+tcp_/i.test(req.headers.get("authorization") ?? "")) { // (non-browser MCP clients send a Bearer token and no Origin)
      const site = req.headers.get("sec-fetch-site");
      if (site !== "same-origin" && site !== "none") return err(c, 403, "origin_required", "This request must include an Origin header.");
    }
    return next();
  };
}

/** SHA-256 CSP hashes of the inline `<script>` blocks of the built SPA's index.html (the pre-paint theme snippet). */
export function inlineScriptHashes(webDistDir: string | null): string[] {
  if (!webDistDir) return [];
  try {
    const html = readFileSync(join(webDistDir, "index.html"), "utf8");
    return [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => `'sha256-${createHash("sha256").update(m[1]!).digest("base64")}'`);
  } catch { return []; }
}

/**
 * `workerEval`: the policy for the Typst compiler worker script. Its wasm-bindgen glue calls `Function(...)` (a CSP "eval"), so that one
 * script response (and only it: the page keeps the strict policy) additionally allows 'unsafe-eval'.
 */
export function buildCsp(scriptHashes: string[], opts: { workerEval?: boolean } = {}): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'wasm-unsafe-eval'${opts.workerEval ? " 'unsafe-eval'" : ""}${scriptHashes.length ? ` ${scriptHashes.join(" ")}` : ""}`,
    "worker-src 'self' blob:",
    "connect-src 'self' ws: wss:",
    "img-src 'self' data: blob:",
    "font-src 'self' data: blob:",
    "style-src 'self' 'unsafe-inline'", // CodeMirror, React and the typst renderer set inline styles
    "media-src 'self' blob:",
    "frame-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** Security headers on every response in `accounts` mode. Headers a handler already set (e.g. the asset sandbox CSP) win. */
export function securityHeaders(auth: AuthService, csp: string): MiddlewareHandler {
  return async (c, next) => {
    await next();
    const h = c.res.headers;
    const set = (k: string, v: string) => { if (!h.has(k)) h.set(k, v); };
    set("content-security-policy", csp);
    set("x-content-type-options", "nosniff");
    set("referrer-policy", "same-origin");
    set("x-frame-options", "DENY");
    if (isHttps(c.req.raw, auth.config, auth.publicUrl)) set("strict-transport-security", "max-age=31536000");
  };
}

/**
 * General API burst limiter (`accounts` mode): RATE_LIMIT_API_PER_MIN requests per minute per principal (account, guest session, or
 * address for anonymous callers), `X-RateLimit-*` headers on every API response, 429 + `Retry-After` beyond it. Health checks are exempt.
 */
export function apiRateLimit(auth: AuthService): MiddlewareHandler {
  return async (c, next) => {
    const mcp = c.req.path === "/mcp";
    const max = mcp ? auth.config.limits.rateLimitMcpPerMin : auth.config.limits.rateLimitApiPerMin;
    if (max <= 0 || !(c.req.path.startsWith("/api/") || mcp) || c.req.path === "/api/health") return next();
    const p = c.get("principal");
    const key = auth.limits.rateKey(p);
    const r = auth.rates.hit(`${mcp ? "mcp" : "api"}:${key}`, max, 60_000);
    c.header("x-ratelimit-limit", String(max));
    if (!r.ok) {
      c.header("x-ratelimit-remaining", "0");
      c.header("x-ratelimit-reset", String(r.retryAfterSec));
      auth.limits.noteHit("rate_limit_api", p.userId ?? null);
      throw new RateLimitedError(`Too many requests. Try again in ${r.retryAfterSec} seconds.`, r.retryAfterSec);
    }
    c.header("x-ratelimit-remaining", String(r.remaining));
    c.header("x-ratelimit-reset", String(r.resetSec));
    return next();
  };
}

/** The two routes a signed export link (`auth/export-links.ts`) may open, and the purpose it must have been signed for. */
const SIGNED_EXPORT_ROUTES: Record<string, ExportPurpose | undefined> = { "GET /api/projects/:id/export.pdf": "pdf", "GET /api/projects/:id/pages/:file": "png" };

/** Default-deny route guard driven by `ROUTE_POLICY`. No-op in `none` mode. */
export function routeGuard(auth: AuthService): MiddlewareHandler {
  return async (c, next) => {
    if (auth.mode === "none") return next();
    const route = matchedRoutes(c).find((r) => r.method !== "ALL");
    if (!route) return next(); // nothing will handle it: the 404 handler answers
    const key = routeKey(route.method, route.path);
    const policy = ROUTE_POLICY[key];
    const principal = c.get("principal");
    if (!policy) {
      log.error("route without an access policy; refusing it", { route: key });
      return err(c, 500, "route_unguarded", "This endpoint has no access policy.");
    }
    switch (policy.kind) {
      case "public":
        return next();
      case "ws":
        return next(); // decided in the upgrade handler (close codes 4401/4403/4404)
      case "mcp": {
        // `Authorization: Bearer tcp_...` (API token) or, for browser debugging, a session cookie
        if (principal.tokenError) {
          c.header("www-authenticate", 'Bearer realm="typst-collab", error="invalid_token"');
          return err(c, 401, "invalid_token", "The API token is invalid, revoked or expired, or its account is disabled. Create a new one under Account > API tokens.");
        }
        if (principal.restricted) return deny(c, auth.authorize(principal, "authenticated"));
        if (principal.kind === "guest") return err(c, 403, "guest_forbidden", "MCP is not available to share-link guests.");
        if (principal.kind !== "user" && principal.kind !== "token") {
          c.header("www-authenticate", 'Bearer realm="typst-collab"');
          return err(c, 401, "unauthenticated", "MCP needs an API token: send `Authorization: Bearer tcp_...` (create one under Account > API tokens).");
        }
        return next();
      }
      case "admin": {
        const d = auth.authorize(principal, "admin");
        return d.ok ? next() : deny(c, d);
      }
      case "authenticated": {
        const d = auth.authorize(principal, "authenticated", {}, { allowRestricted: policy.allowRestricted, allowGuest: policy.allowGuest });
        return d.ok ? next() : deny(c, d);
      }
      case "project": {
        const projectId = pathParam(route.path, c.req.path, policy.param ?? "id");
        // `export_pdf` (MCP) hands agents a signed, expiring link for exactly these two reads: it replaces the session, nothing else
        const signedPurpose = SIGNED_EXPORT_ROUTES[key];
        const link = signedPurpose && c.req.query("sig") !== undefined
          ? auth.exportLinks.verify(projectId ?? "", signedPurpose, signedPurpose === "png" ? (pathParam(route.path, c.req.path, "file") ?? "") : "", new URL(c.req.url).searchParams)
          : null;
        if (link && !link.ok) return err(c, link.reason === "expired" ? 410 : 403, link.reason === "expired" ? "link_expired" : "invalid_link", link.reason === "expired" ? "This download link has expired; ask the agent for a new one." : "This download link is not valid.");
        if (!link) {
          const d = auth.authorize(principal, policy.action, { projectId });
          if (!d.ok) return deny(c, d);
        }
        if (policy.export && principal.kind === "guest" && !link && !auth.guestExport()) return err(c, 403, "guest_export_disabled", "Exporting is disabled for guests on this server.");
        if (policy.heavy) {
          // compile / export / render: a stricter per-minute bucket, and (compiles) a cap on how many run at once per user
          const key = auth.limits.rateKey(principal);
          const max = auth.config.limits.rateLimitHeavyPerMin;
          if (max > 0 && auth.limits.enforced()) {
            const r = auth.rates.hit(`heavy:${key}`, max, 60_000);
            if (!r.ok) { auth.limits.noteHit("rate_limit_heavy", principal.userId ?? null); throw new RateLimitedError(`Too many compile/export requests. Try again in ${r.retryAfterSec} seconds.`, r.retryAfterSec, "rate_limited_heavy"); }
          }
          const release = policy.heavy === "compile" ? auth.limits.acquire("compile", auth.limits.userKey(principal)) : () => {};
          if (!release) throw auth.limits.capError("compile");
          try { return await next(); } finally { release(); }
        }
        return next();
      }
    }
  };
}

function deny(c: Context, d: ReturnType<AuthService["authorize"]>) {
  if (d.ok) throw new Error("deny() called with an allow decision");
  return err(c, d.status, d.code, d.message);
}
