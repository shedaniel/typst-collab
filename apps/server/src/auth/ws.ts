import type { Context } from "hono";
import { WS_CLOSE, type ProjectRole } from "@typst-collab/shared";
import type { AuthService } from "./service";
import type { Principal, ProjectAction } from "./types";

export type WsAccess =
  | { ok: true; principal: Principal; role: ProjectRole; canWrite: boolean }
  | { ok: false; code: number; reason: string };

/** Managers write like editors (the Yjs socket treats them identically); commenters and viewers are read-only. */
export const canWriteRole = (role: ProjectRole) => role === "owner" || role === "manager" || role === "editor";

/** Decide a websocket connection's rights from a (fresh or re-validated) principal. Used at upgrade and again on revalidation. */
export function wsAccessFor(auth: AuthService, principal: Principal, projectId: string, action: ProjectAction = "project:read"): WsAccess {
  if (auth.mode === "none") return { ok: true, principal, role: "owner", canWrite: true };
  const d = auth.authorize(principal, action, { projectId });
  if (!d.ok) {
    if (d.code === "setup_required" || d.code === "password_change_required") return { ok: false, code: WS_CLOSE.forbidden, reason: d.code };
    if (d.status === 401) return { ok: false, code: WS_CLOSE.unauthenticated, reason: "unauthenticated" };
    if (d.status === 404) return { ok: false, code: WS_CLOSE.notFound, reason: "project not found" };
    return { ok: false, code: WS_CLOSE.forbidden, reason: "forbidden" };
  }
  const role = d.role ?? "viewer";
  return { ok: true, principal, role, canWrite: canWriteRole(role) };
}

/** Authorise a websocket upgrade request (call before touching the project: no doc is loaded, no tinymist spawned for a denied caller). */
export function wsAccess(auth: AuthService, c: Context, projectId: string, action: ProjectAction = "project:read"): WsAccess {
  const server = (c.env as { server?: unknown } | undefined)?.server;
  return wsAccessFor(auth, c.get("principal") ?? auth.principalOf(c.req.raw, server), projectId, action);
}

/** Intervals (ms) for re-validating long-lived connections; lowered by tests. */
export const wsTuning = { recheckMs: 10_000, messageRecheckMs: 2_000, noticeEveryMs: 5_000 };

/** Re-check every ~10 s that a long-lived connection is still allowed (logout, disabled user, member removed, role changed). */
export function watchAccess(auth: AuthService, initial: Extract<WsAccess, { ok: true }>, projectId: string, onChange: (a: WsAccess) => void, everyMs = wsTuning.recheckMs): () => void {
  if (auth.mode === "none") return () => {};
  let last = initial;
  const check = () => {
    const next = wsAccessFor(auth, auth.refresh(last.principal), projectId);
    if (!next.ok || next.role !== last.role) onChange(next);
    if (next.ok) last = next;
  };
  const t = setInterval(check, Math.min(everyMs, 2_000_000_000)); // (larger delays overflow to 1 ms)
  t.unref?.();
  const off = auth.onAccessChanged(check); // link revoked, member removed, user disabled ...: re-check right away
  return () => { clearInterval(t); off(); };
}
