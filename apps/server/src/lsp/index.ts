import type { ServerWebSocket } from "bun";
import { authOf } from "../auth";
import { watchAccess, wsAccess } from "../auth/ws";
import type { Mount } from "../context";
import { NotFoundError } from "../core/errors";
import { upgradeWebSocket } from "../core/ws";
import { LspBridge } from "./bridge";

export const mount: Mount = (app, ctx) => {
  const auth = authOf(ctx);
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
      return {
        onOpen(_event, ws) {
          if (!access.ok) { ws.close(access.code, access.reason); return; }
          stopWatch = watchAccess(auth, access, projectId, (next) => { if (!next.ok) { bridge?.close(); ws.close(next.code, auth.endReason(access.principal)); } });
          const raw = ws.raw as ServerWebSocket<unknown>;
          bridge = new LspBridge(ctx, projectId, {
            send: (text) => void ws.send(text),
            close: (code, reason) => ws.close(code, reason),
            bufferedAmount: () => raw.getBufferedAmount(),
          });
        },
        onMessage(event, ws) {
          if (typeof event.data !== "string") return ws.close(1003, "Text frames only");
          bridge?.receive(event.data);
        },
        onClose() {
          stopWatch();
          bridge?.close();
        },
      };
    }),
  );
};
