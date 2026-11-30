import type { ServerWebSocket } from "bun";
import { authOf } from "../auth";
import { WS_CLOSE } from "@typst-collab/shared";
import { watchAccess, wsAccess } from "../auth/ws";
import type { Mount } from "../context";
import { NotFoundError } from "../core/errors";
import { dropSlowPeer, upgradeWebSocket } from "../core/ws";
import { LspBridge } from "./bridge";

export const mount: Mount = (app, ctx) => {
  const auth = authOf(ctx);
  // LSP_MAX_SESSIONS (all modes). Checked after the per-user cap (MAX_LSP_PER_USER, close 4429): a user at their own limit is told that first.
  let activeSessions = 0;
  const acquireGlobal = (): (() => void) | null => {
    const max = ctx.config.runtime.lspMaxSessions;
    if (max > 0 && activeSessions >= max) return null;
    activeSessions++;
    let done = false;
    return () => { if (!done) { done = true; activeSessions--; } };
  };
  app.get(
    "/ws/lsp/:projectId",
    async (c, next) => {
      const id = c.req.param("projectId");
      // accounts mode: a denied caller is let through to the upgrade, which closes the socket with 4401/4403/4404 (no existence leak)
      const a = wsAccess(auth, c, id);
      if (a.ok && !(await ctx.store.getProject(id))) throw new NotFoundError(`Project "${id}" not found`);
      return next();
    },
    upgradeWebSocket((c) => {
      const projectId = c.req.param("projectId")!;
      const access = wsAccess(auth, c, projectId); // before anything is spawned
      let bridge: LspBridge | null = null;
      let stopWatch = () => {};
      let release: (() => void)[] = [];
      return {
        onOpen(_event, ws) {
          if (!access.ok) { ws.close(access.code, access.reason); return; }
          // caps: websocket connections per address, language servers per user (each one is a tinymist process)
          const server = (c.env as { server?: unknown } | undefined)?.server;
          const ip = auth.clientIp(c.req.raw, server);
          const ws1 = auth.limits.acquire("ws", ip);
          if (!ws1) { ws.close(WS_CLOSE.tooManyConnections, "too_many_connections"); return; }
          const lsp1 = auth.limits.acquire("lsp", auth.limits.userKey(access.principal));
          if (!lsp1) { ws1(); ws.close(WS_CLOSE.tooManyConnections, "too_many_lsp"); return; }
          // global cap: one tinymist (~65-95 MB RSS + a CPU burst at start) per socket; 1013 = "try again later" (the editor backs off)
          const gl = acquireGlobal();
          if (!gl) { lsp1(); ws1(); ws.close(WS_CLOSE.serverBusy, "too_many_lsp_sessions"); return; }
          release = [ws1, lsp1, gl];
          stopWatch = watchAccess(auth, access, projectId, (next) => { if (!next.ok) { bridge?.close(); ws.close(next.code, auth.endReason(access.principal)); } });
          const raw = ws.raw as ServerWebSocket<unknown>;
          bridge = new LspBridge(ctx, projectId, {
            send: (text) => void ws.send(text),
            close: (code, reason) => { if (code === WS_CLOSE.slowConsumer) dropSlowPeer(raw); else ws.close(code, reason); },
            bufferedAmount: () => raw.getBufferedAmount(),
          });
        },
        onMessage(event, ws) {
          if (typeof event.data !== "string") return ws.close(1003, "Text frames only");
          bridge?.receive(event.data);
        },
        onClose() {
          for (const r of release) r();
          stopWatch();
          bridge?.close();
        },
      };
    }),
  );
};
