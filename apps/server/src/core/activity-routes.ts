import type { Hono } from "hono";
import type { ActivityEvent } from "@typst-collab/shared";
import type { AuthService } from "../auth/service";
import { stripIps } from "../auth/redact";
import type { ProjectStore } from "../context";
import { NotFoundError, ValidationError } from "./errors";

export const HEARTBEAT_MS = 20_000;

const int = (v: string | undefined, name: string): number | undefined => {
  if (v === undefined || v === "") return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new ValidationError(`"${name}" must be a non-negative number`);
  return Math.floor(n);
};

/**
 * GET /api/projects/:id/activity?limit=50&before=<ts>   ActivityEvent[] newest first
 * GET /api/projects/:id/activity/stream                 text/event-stream: `event: activity` + JSON ActivityEvent (aggregated edits are
 *                                                       re-sent with the same id when updated), `: hb` comments every 20 s.
 */
export function mountActivity(app: Hono, store: ProjectStore, opts: { heartbeatMs?: number; auth?: AuthService } = {}) {
  const auth = opts.auth;
  app.get("/api/projects/:id/activity", async (c) => {
    const limit = int(c.req.query("limit"), "limit");
    const before = int(c.req.query("before"), "before");
    return c.json(await store.listActivity(c.req.param("id"), { limit, before }));
  });

  // Agent change log (what agents themselves did). SSE: `agent-change` activity events (not stored) announce new rows.
  app.get("/api/projects/:id/agent-sessions", async (c) => c.json(await store.listAgentSessions(c.req.param("id"))));
  app.get("/api/projects/:id/agent-sessions/:sessionId/changes", async (c) => {
    const after = int(c.req.query("after"), "after");
    return c.json(await store.listAgentChanges(c.req.param("id"), c.req.param("sessionId"), { after }));
  });

  app.get("/api/projects/:id/activity/stream", async (c) => {
    const id = c.req.param("id");
    if (!(await store.getProject(id))) throw new NotFoundError("Project not found");
    const enc = new TextEncoder();
    const signal = c.req.raw.signal;
    const principal = c.get("principal");
    const redact = auth && !auth.canSeeIps(principal) ? stripIps : <T,>(v: T) => v; // SHOW_IPS
    let cleanup = () => {};
    const body = new ReadableStream<Uint8Array>({
      start(ctrl) {
        let closed = false;
        const send = (s: string) => { if (!closed) { try { ctrl.enqueue(enc.encode(s)); } catch { cleanup(); } } };
        // 2 KiB padding comment defeats proxies/browsers that buffer the first bytes of a response.
        send(`: ${" ".repeat(2048)}\nretry: 3000\n\n`);
        send(`event: ready\ndata: {}\n\n`);
        const unsub = store.subscribeActivity(id, (e: ActivityEvent) => send(`id: ${e.id}\nevent: activity\ndata: ${JSON.stringify(redact(e))}\n\n`));
        // long-lived stream: stop it when the session was revoked / the user disabled / the link revoked / access to the project was removed
        const stillAllowed = () => !(auth && auth.mode === "accounts" && !auth.authorize(auth.refresh(principal), "project:read", { projectId: id }).ok);
        // the page learns why it was cut off: `event: session-ended` with {reason: revoked|expired|disabled|access-lost}, then the stream closes
        const end = () => { send(`event: session-ended\ndata: ${JSON.stringify({ reason: auth!.endReason(principal) })}\n\n`); cleanup(); };
        const offAccess = auth?.onAccessChanged(() => { if (!stillAllowed()) end(); });
        const hb = setInterval(() => {
          if (!stillAllowed()) { end(); return; }
          send(`: hb ${Date.now()}\n\n`);
        }, opts.heartbeatMs ?? HEARTBEAT_MS);
        cleanup = () => {
          if (closed) return;
          closed = true;
          clearInterval(hb);
          offAccess?.();
          unsub();
          signal.removeEventListener("abort", cleanup);
          try { ctrl.close(); } catch { /* already closed */ }
        };
        signal.addEventListener("abort", cleanup);
      },
      cancel() { cleanup(); },
    });
    return new Response(body, {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      },
    });
  });
}
