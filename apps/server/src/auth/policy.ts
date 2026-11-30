import type { Hono } from "hono";
import type { ProjectAction } from "./types";

/**
 * The route inventory: EVERY registered route and websocket has an explicit decision here, keyed `METHOD pattern` (HEAD is the
 * same as GET). `test/auth-inventory.test.ts` fails when a registered route is missing from this table or an entry here no longer
 * exists, and the guard (`middleware.ts`) refuses to serve a matched route without an entry (accounts mode: 500 `route_unguarded`).
 *
 *  - `public`        no session needed (the handler may still look at the session itself). Keep this list tiny.
 *  - `authenticated` any signed-in account (share-link guests only with `allowGuest`); per-resource checks, if any, happen inside the handler (noted).
 *  - `project`       `export: true` routes are additionally closed to guests when the admin setting `guest_export` is off.
 *  - `project`       needs `action` on the project named by the `param` path segment (default `:id`).
 *  - `ws`            websocket: authorised inside the upgrade handler (`AuthService`/`wsAccess`), which closes with 4401/4403/4404.
 *  - `admin`         instance administrators only (`/api/admin/*`).
 *  - `mcp`           /mcp: a signed-in account; every tool call is additionally scoped to that account's projects (`scoped.ts`).
 */
export type RoutePolicy =
  | { kind: "public"; why: string }
  | { kind: "authenticated"; allowRestricted?: boolean; allowGuest?: boolean; note?: string }
  | { kind: "project"; action: ProjectAction; param?: string; note?: string; export?: boolean; heavy?: "compile" | "export" }
  | { kind: "ws"; action: "project:read"; param: string }
  | { kind: "admin" }
  | { kind: "mcp" };

const pub = (why: string): RoutePolicy => ({ kind: "public", why });
const authed = (note?: string, allowRestricted = false, allowGuest = false): RoutePolicy => ({ kind: "authenticated", note, allowRestricted, allowGuest });
const guestOk = (note?: string) => authed(note, false, true);
const proj = (action: ProjectAction, note?: string): RoutePolicy => ({ kind: "project", action, note });
/** Expensive routes: their own (stricter) rate bucket; `compile` ones also count against MAX_COMPILES_PER_USER. */
const compileRoute: RoutePolicy = { kind: "project", action: "project:read", export: true, heavy: "compile" };
const exportRoute: RoutePolicy = { kind: "project", action: "project:read", export: true, heavy: "export" };
const heavyRead: RoutePolicy = { kind: "project", action: "project:read", heavy: "compile" };
const read = proj("project:read"), comment = proj("project:comment"), edit = proj("project:edit"), manage = proj("project:manage"), own = proj("project:own");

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
  "GET /api/auth/me": authed("allowed in setup state so the SPA can show the forced password screen; guests get their link info", true, true),
  "GET /api/auth/sessions": authed(),
  "DELETE /api/auth/sessions/:id": authed("only the caller's own sessions"),
  "POST /api/auth/logout-all": authed(),
  "GET /api/session": guestOk("random identity (none) / the account or guest identity (accounts)"),
  "GET /api/config": guestOk("publicUrl / mcpUrl / versions"),

  // ---- sharing, invites, registration (P2)
  "POST /api/shares/resolve": pub("share link entry page: resolve a token (rate limited per IP, Origin checked)"),
  "POST /api/shares/:token/join": pub("share link entry: guest session or account grant (rate limited per IP)"),
  "GET /api/invites/:token": pub("invite landing page info (rate limited per IP)"),
  "POST /api/invites/:token/register": pub("create an account from an invite (rate limited per IP)"),
  "POST /api/auth/register": pub("open registration (only when REGISTRATION=open; rate limited per IP)"),
  "GET /api/users/lookup": authed("prefix search for the Share dialog; rate limited per user"),
  "POST /api/admin/invites": authed("admins; other accounts only when users_can_invite (checked in the handler)"),
  "GET /api/admin/invites": authed("admins: all invites; accounts with users_can_invite: their own (checked in the handler)"),
  "DELETE /api/admin/invites/:id": authed("admins any invite; accounts only their own (checked in the handler)"),
  "GET /api/admin/users/:id/sessions": { kind: "admin" },
  "DELETE /api/admin/users/:id/sessions": { kind: "admin" },
  "DELETE /api/admin/users/:id/sessions/:sid": { kind: "admin" },
  "PATCH /api/auth/me": guestOk("own display name / icon / colour (accounts and guests)"),
  "GET /api/admin/projects": { kind: "admin" },
  "GET /api/admin/audit": { kind: "admin" },
  "POST /api/admin/usage/recompute": { kind: "admin" },
  "GET /api/account/tokens": authed("API tokens of the caller's account (accounts only; tokens themselves only work on /mcp)"),
  "POST /api/account/tokens": authed("creates an API token; the secret is returned once"),
  "PATCH /api/account/tokens/:id": authed("own tokens only"),
  "DELETE /api/account/tokens/:id": authed("own tokens only"),
  "GET /api/admin/tokens": { kind: "admin" },
  "DELETE /api/admin/tokens/:id": { kind: "admin" },
  "GET /api/account/usage": authed("the caller's storage, projects and limits (accounts only)"),
  "GET /api/admin/settings": { kind: "admin" },
  "PATCH /api/admin/settings": { kind: "admin" },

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
  [`DELETE ${P}`]: own,
  [`GET ${P}/access`]: read,
  [`POST ${P}/transfer`]: own,
  [`POST ${P}/clone`]: proj("project:read", "'Copy to my account': owner/admin/manager, or a member whose grant/link allows cloning (checked in the handler); guests need an account"),
  [`GET ${P}/shares`]: manage,
  [`POST ${P}/shares`]: manage,
  [`PATCH ${P}/shares/:linkId`]: manage,
  [`DELETE ${P}/shares/:linkId`]: manage,
  [`GET ${P}/usage`]: own,
  [`GET ${P}/authors`]: read,
  [`PUT ${P}/authors/aliases`]: manage,
  [`DELETE ${P}/authors/aliases/:fromId`]: manage,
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
  [`DELETE ${P}/versions/:vid`]: manage,
  [`POST ${P}/versions/prune`]: manage,
  [`GET ${P}/export.zip`]: exportRoute,

  // ---- comments / suggestions (REST for roles that cannot write the Y.Doc)
  [`GET ${P}/threads`]: read,
  [`POST ${P}/threads`]: comment,
  [`POST ${P}/threads/:threadId/replies`]: comment,
  [`POST ${P}/threads/:threadId/resolve`]: comment,
  [`PATCH ${P}/threads/:threadId/messages/:messageId`]: proj("project:comment", "your own message only (checked in the handler)"),
  [`DELETE ${P}/threads/:threadId/messages/:messageId`]: proj("project:comment", "own message; owners/admins any (checked in the handler)"),
  [`DELETE ${P}/threads/:threadId`]: proj("project:comment", "own thread without foreign replies; owners/admins any (checked in the handler)"),
  [`POST ${P}/threads/:threadId/accept`]: edit,
  [`POST ${P}/threads/:threadId/reject`]: edit,

  // ---- AI check (relays the document text to a third-party detector: editors and above only)
  [`POST ${P}/ai-check`]: proj("project:edit", "rate limited per user; the handler is a 404 while AI_DETECT=off"),

  // ---- activity, agent sessions
  [`GET ${P}/activity`]: read,
  [`GET ${P}/activity/stream`]: read,
  [`GET ${P}/agent-sessions`]: read,
  [`GET ${P}/agent-sessions/:sessionId/changes`]: read,

  // ---- compile module
  [`POST ${P}/compile`]: compileRoute,
  [`GET ${P}/export.pdf`]: compileRoute,
  [`GET ${P}/export-options`]: read,
  [`GET ${P}/export.png.zip`]: compileRoute,
  [`GET ${P}/export.svg.zip`]: compileRoute,
  [`GET ${P}/check`]: heavyRead,
  [`GET ${P}/pages/:file`]: heavyRead,

  // ---- shared resources
  "GET /api/cite/lookup": guestOk("`?project=` additionally needs project:read (checked in the handler)"),
  "GET /api/packages/index.json": guestOk(),
  "GET /api/packages/preview/:file": guestOk(),
  "GET /api/fonts/default": guestOk(),
  "GET /api/fonts/files/:file": guestOk(),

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
