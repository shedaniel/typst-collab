/**
 * Shared WebSocket plumbing. Modules register WS routes with:
 *
 *   import { upgradeWebSocket } from "../core/ws";
 *   app.get("/ws/foo/:id", upgradeWebSocket((c) => ({ onOpen, onMessage, onClose })));
 *
 * `Bun.serve` in index.ts is given `websocket` below and must pass `{ server }` as the Hono env (see `serve`).
 */
import { upgradeWebSocket, websocket as honoWebSocket } from "hono/bun";

export { upgradeWebSocket };

/** Bun.serve `websocket` option shared by every WS route. */
export const websocket = {
  ...honoWebSocket,
  maxPayloadLength: 64 * 1024 * 1024,
  idleTimeout: 120,
  sendPings: true,
};
