import type { ServerWebSocket } from "bun";
import type { Mount } from "../context";
import { NotFoundError } from "../core/errors";
import { upgradeWebSocket } from "../core/ws";
import { LspBridge } from "./bridge";

export const mount: Mount = (app, ctx) => {
  app.get(
    "/ws/lsp/:projectId",
    async (c, next) => {
      const id = c.req.param("projectId");
      if (!(await ctx.store.getProject(id))) throw new NotFoundError(`Project "${id}" not found`);
      return next();
    },
    upgradeWebSocket((c) => {
      const projectId = c.req.param("projectId")!;
      let bridge: LspBridge | null = null;
      return {
        onOpen(_event, ws) {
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
          bridge?.close();
        },
      };
    }),
  );
};
