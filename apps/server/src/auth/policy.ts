import type { Hono } from "hono";
import type { ProjectAction } from "./types";

/**
 * The route inventory: EVERY registered route and websocket has an explicit decision here, keyed `METHOD pattern` (HEAD is the
 * same as GET). `test/auth-inventory.test.ts` fails when a registered route is missing from this table or an entry here no longer
 * exists, and the guard (`middleware.ts`) refuses to serve a matched route without an entry (accounts mode: 500 `route_unguarded`).
 *
 *  - `public`        no session needed (the handler may still look at the session itself). Keep this list tiny.
 *  - `authenticated` any signed-in account; per-resource checks, if any, happen inside the handler (noted).
 *  - `project`       needs `action` on the project named by the `param` path segment (default `:id`).
 *  - `ws`            websocket: authorised inside the upgrade handler (`AuthService`/`wsAccess`), which closes with 4401/4403/4404.
 *  - `admin`         instance administrators only (`/api/admin/*`).
 *  - `mcp`           /mcp: a signed-in account; every tool call is additionally scoped to that account's projects (`scoped.ts`).
 */
export type RoutePolicy =
  | { kind: "public"; why: string }
  | { kind: "authenticated"; allowRestricted?: boolean; note?: string }
  | { kind: "project"; action: ProjectAction; param?: string; note?: string }
  | { kind: "ws"; action: "project:read"; param: string }
  | { kind: "admin" }
  | { kind: "mcp" };

const pub = (why: string): RoutePolicy => ({ kind: "public", why });
const authed = (note?: string, allowRestricted = false): RoutePolicy => ({ kind: "authenticated", note, allowRestricted });
const proj = (action: ProjectAction, note?: string): RoutePolicy => ({ kind: "project", action, note });
const read = proj("project:read"), comment = proj("project:comment"), edit = proj("project:edit"), manage = proj("project:manage");

const P = "/api/projects/:id";

export const ROUTE_POLICY: Record<string, RoutePolicy> = {
  // ---- public
  "GET /api/health": pub("liveness probe (Docker healthcheck, Tailscale sidecar)"),
  "GET /api/auth/config": pub("the SPA needs the mode before login"),
  "POST /api/auth/login": pub("login itself (rate limited, Origin checked)"),
  "POST /api/auth/logout": pub("idempotent; works without a session"),
  "POST /api/auth/change-password": pub("allowed in setup state; the handler requires and verifies the session itself"),
  "GET /*": pub("SPA static files and client-side routes; /api, /ws, /mcp paths get a JSON 404 here"),

  // ---- account
  "GET /api/auth/me": authed("allowed in setup state so the SPA can show the forced password screen", true),
  "GET /api/auth/sessions": authed(),
  "DELETE /api/auth/sessions/:id": authed("only the caller's own sessions"),
  "POST /api/auth/logout-all": authed(),
  "GET /api/session": authed("random identity (none) / the account identity (accounts)"),
  "GET /api/config": authed("publicUrl / mcpUrl / versions"),

  // ---- admin
  "GET /api/admin/users": { kind: "admin" },
  "POST /api/admin/users": { kind: "admin" },
  "PATCH /api/admin/users/:id": { kind: "admin" },
  "POST /api/admin/users/:id/reset-password": { kind: "admin" },
  "DELETE /api/admin/users/:id": { kind: "admin" },

  // ---- projects
  "GET /api/projects": authed("list is filtered to the caller's accessible projects"),
  "GET /api/templates": authed(),
  "POST /api/projects": authed("creates a project owned by the caller"),
  "POST /api/projects/import": authed("creates a project owned by the caller"),
  [`GET ${P}`]: read,
  [`PATCH ${P}`]: manage,
  [`DELETE ${P}`]: proj("project:delete"),
  [`GET ${P}/access`]: read,
  [`POST ${P}/transfer`]: proj("project:transfer"),
  [`GET ${P}/members`]: manage,
  [`PUT ${P}/members`]: manage,
  [`DELETE ${P}/members/:userId`]: manage,

  // ---- files, assets, versions
  [`GET ${P}/tree`]: read,
  [`GET ${P}/files/*`]: read,
  [`PUT ${P}/files/*`]: edit,
  [`DELETE ${P}/files/*`]: edit,
  [`POST ${P}/move`]: edit,
  [`POST ${P}/dirs`]: edit,
  [`PUT ${P}/assets/*`]: edit,
  [`GET ${P}/assets/*`]: read,
  [`GET ${P}/blobs/:hash`]: proj("project:read", "only hashes the project (or one of its versions) references"),
  [`GET ${P}/versions`]: read,
  [`POST ${P}/versions`]: edit,
  [`GET ${P}/versions/:vid`]: read,
  [`POST ${P}/versions/:vid/restore`]: edit,
  [`GET ${P}/export.zip`]: read,

  // ---- comments / suggestions (REST for roles that cannot write the Y.Doc)
  [`GET ${P}/threads`]: read,
  [`POST ${P}/threads`]: comment,
  [`POST ${P}/threads/:threadId/replies`]: comment,
  [`POST ${P}/threads/:threadId/resolve`]: comment,
  [`POST ${P}/threads/:threadId/accept`]: edit,
  [`POST ${P}/threads/:threadId/reject`]: edit,

  // ---- activity, agent sessions
  [`GET ${P}/activity`]: read,
  [`GET ${P}/activity/stream`]: read,
  [`GET ${P}/agent-sessions`]: read,
  [`GET ${P}/agent-sessions/:sessionId/changes`]: read,

  // ---- compile module
  [`POST ${P}/compile`]: read,
  [`GET ${P}/export.pdf`]: read,
  [`GET ${P}/export-options`]: read,
  [`GET ${P}/export.png.zip`]: read,
  [`GET ${P}/export.svg.zip`]: read,
  [`GET ${P}/check`]: read,
  [`GET ${P}/pages/:file`]: read,

  // ---- shared resources
  "GET /api/cite/lookup": authed("`?project=` additionally needs project:read (checked in the handler)"),
  "GET /api/packages/index.json": authed(),
  "GET /api/packages/preview/:file": authed(),
  "GET /api/fonts/default": authed(),
  "GET /api/fonts/files/:file": authed(),

  // ---- websockets and MCP
  "GET /ws/yjs/:projectId": { kind: "ws", action: "project:read", param: "projectId" },
  "GET /ws/lsp/:projectId": { kind: "ws", action: "project:read", param: "projectId" },
  "POST /mcp": { kind: "mcp" },
  "GET /mcp": { kind: "mcp" },
  "DELETE /mcp": { kind: "mcp" },
};

export const routeKey = (method: string, path: string) => `${method === "HEAD" ? "GET" : method} ${path}`;

/** Every `METHOD pattern` the app serves (middleware excluded; HEAD folded into GET), sorted. */
export function inventory(app: Hono): string[] {
  const keys = new Set<string>();
  for (const r of app.routes) if (r.method !== "ALL") keys.add(routeKey(r.method, r.path));
  return [...keys].sort();
}

/** Value of the `:name` segment of `pattern` in a concrete path. */
export function pathParam(pattern: string, path: string, name: string): string | undefined {
  const p = pattern.split("/"), a = path.split("/");
  const i = p.indexOf(`:${name}`);
  if (i < 0 || i >= a.length) return undefined;
  try { return decodeURIComponent(a[i]!); } catch { return a[i]; }
}
