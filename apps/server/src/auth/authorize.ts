import type { Action, Decision, Principal, ProjectRole, Resource } from "./types";
import type { RoleInfo } from "./roles";

/** What each project role may do. Admin = owner-equivalent on every project. */
const ROLE_ACTIONS: Record<ProjectRole, ReadonlySet<Action>> = {
  viewer: new Set<Action>(["project:read"]),
  commenter: new Set<Action>(["project:read", "project:comment"]),
  editor: new Set<Action>(["project:read", "project:comment", "project:edit"]),
  manager: new Set<Action>(["project:read", "project:comment", "project:edit", "project:manage"]),
  owner: new Set<Action>(["project:read", "project:comment", "project:edit", "project:manage", "project:own"]),
};

export const canDo = (role: ProjectRole, action: Action) => ROLE_ACTIONS[role].has(action);

export interface AuthorizeDeps {
  mode: "accounts" | "none";
  roleOf(principal: Principal, projectId: string): RoleInfo | null;
}

const deny = (status: 401 | 403 | 404, code: string, message: string): Decision => ({ ok: false, status, code, message });

export const UNAUTHENTICATED = deny(401, "unauthenticated", "Sign in to continue.");
export const GUEST_FORBIDDEN = deny(403, "guest_forbidden", "Sign in with an account to do that.");

/**
 * THE decision point. Every REST route, websocket, SSE stream and MCP call goes through here (directly or via the route guard);
 * this is also the only function that knows about `AUTH_MODE`: in `none` mode it allows everything.
 *
 * Order: mode -> restriction (setup / forced password change) -> authentication -> project role.
 * A project the caller has no role on is reported as 404 (its existence is not revealed); an insufficient role is 403.
 */
export function authorize(deps: AuthorizeDeps, principal: Principal, action: Action, resource: Resource = {}, opts: { allowRestricted?: boolean; allowGuest?: boolean } = {}): Decision {
  if (deps.mode === "none") return { ok: true, role: "owner" };
  if (principal.restricted && !opts.allowRestricted) {
    return principal.restricted === "setup_required"
      ? deny(403, "setup_required", "This instance is not set up yet: sign in as the administrator and choose a new password.")
      : deny(403, "password_change_required", "You must choose a new password before continuing.");
  }
  if (principal.kind === "token") {
    // API tokens (MCP only): the owner's rights capped by scope; never administration; creating/deleting projects needs a write token without a project restriction
    if (action === "admin") return deny(403, "forbidden", "API tokens cannot use administrator functions.");
    if ((action === "project:create" || action === "project:own") && (principal.tokenScope !== "write" || principal.tokenProjectId)) {
      return deny(403, "forbidden", principal.tokenProjectId ? "This API token is restricted to one project." : "This API token is read-only.");
    }
  } else if (principal.kind === "guest") {
    // share-link guests: exactly the link's role on its project; no account-level actions unless a route opts in
    if (action === "authenticated") return opts.allowGuest ? { ok: true } : GUEST_FORBIDDEN;
    if (action === "project:create" || action === "admin") return GUEST_FORBIDDEN;
  } else if (principal.kind !== "user") return UNAUTHENTICATED;
  switch (action) {
    case "authenticated":
    case "project:create":
      return { ok: true };
    case "admin":
      return principal.isAdmin ? { ok: true } : deny(403, "forbidden", "Administrator rights are required.");
    default: {
      if (!resource.projectId) return deny(403, "forbidden", "No project given.");
      const info = deps.roleOf(principal, resource.projectId);
      if (!info) return deny(404, "not_found", "Project not found");
      if (!canDo(info.role, action)) return deny(403, "forbidden", forbiddenMessage(action));
      return { ok: true, role: info.role, viaAdmin: info.viaAdmin };
    }
  }
}

function forbiddenMessage(action: Action): string {
  switch (action) {
    case "project:edit": return "You have view/comment-only access to this project.";
    case "project:comment": return "You have view-only access to this project.";
    case "project:manage": return "Only the project owner or an admin of the project can do that.";
    default: return "Only the project owner can do that.";
  }
}
