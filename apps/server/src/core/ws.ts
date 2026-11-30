/**
 * Shared WebSocket plumbing. Modules register WS routes with:
 *
 *   import { upgradeWebSocket } from "../core/ws";
 *   app.get("/ws/foo/:id", upgradeWebSocket((c) => ({ onOpen, onMessage, onClose })));
 *
 * `Bun.serve` in index.ts is given `websocket` below and must pass `{ server }` as the Hono env (see `serve`).
 */
import type { ServerWebSocket } from "bun";
import { upgradeWebSocket, websocket as honoWebSocket } from "hono/bun";
import { WS_CLOSE } from "@typst-collab/shared";

export { upgradeWebSocket };

/**
 * Stalled peers: a socket whose client does not read keeps every byte we send in the process (10 non-reading peers on a busy project took
 * the server from 100 to 364 MB RSS). Before each send the buffered amount is checked against `WS_MAX_BUFFERED_MB`; over it the peer is closed
 * with 4408 `slow_consumer` (it reconnects and resyncs) and the data is dropped.
 */
export const isSlowPeer = (raw: Pick<ServerWebSocket<unknown>, "getBufferedAmount">, capBytes: number) => capBytes > 0 && raw.getBufferedAmount() > capBytes;

/** Close with 4408; a peer that does not read never sees the close frame, so the socket is terminated shortly after (frees the buffer). */
export function dropSlowPeer(raw: Pick<ServerWebSocket<unknown>, "close" | "terminate">, graceMs = 2000) {
  try { raw.close(WS_CLOSE.slowConsumer, "slow_consumer"); } catch { /* already closed */ }
  const t = setTimeout(() => { try { raw.terminate(); } catch { /* already closed */ } }, graceMs);
  t.unref?.();
}

/** Bun.serve `websocket` option shared by every WS route. */
export const websocket = {
  ...honoWebSocket,
  maxPayloadLength: 64 * 1024 * 1024,
  backpressureLimit: 1024 * 1024 * 1024, // our own cap (WS_MAX_BUFFERED_MB) decides; Bun's default would silently drop messages at 16 MiB
  idleTimeout: 120,
  sendPings: true,
};
