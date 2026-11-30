/** A minimal y-websocket compatible client for Node (uses `ws` so it can send Cookie and Origin like a browser). */
import WebSocket from "ws";
import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as authProtocol from "y-protocols/auth";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";

const MSG_SYNC = 0, MSG_AUTH = 2;

export class YClient {
  readonly doc = new Y.Doc();
  /** Reasons of every "permission denied" message received (y-protocols/auth), e.g. `read-only:viewer`. */
  readonly denied: string[] = [];
  closed: { code: number; reason: string } | null = null;
  private ws!: WebSocket;
  private syncedResolve!: () => void;
  readonly synced = new Promise<void>((r) => (this.syncedResolve = r));

  constructor(readonly baseURL: string, readonly projectId: string, readonly headers: Record<string, string>) {}

  connect(): Promise<this> {
    return new Promise((resolve, reject) => {
      const ws = (this.ws = new WebSocket(`${this.baseURL.replace(/^http/, "ws")}/ws/yjs/${this.projectId}`, { headers: this.headers }));
      ws.binaryType = "arraybuffer";
      ws.on("unexpected-response", (_req, res) => reject(new Error(`upgrade refused: HTTP ${res.statusCode}`)));
      ws.on("error", reject);
      ws.on("close", (code, reason) => { this.closed = { code, reason: reason.toString() }; });
      ws.on("open", () => {
        const e = encoding.createEncoder(); encoding.writeVarUint(e, MSG_SYNC); syncProtocol.writeSyncStep1(e, this.doc); ws.send(encoding.toUint8Array(e));
        resolve(this);
      });
      ws.on("message", (data: ArrayBuffer) => {
        const dec = decoding.createDecoder(new Uint8Array(data));
        const type = decoding.readVarUint(dec);
        if (type === MSG_SYNC) {
          const enc = encoding.createEncoder(); encoding.writeVarUint(enc, MSG_SYNC);
          const mt = syncProtocol.readSyncMessage(dec, enc, this.doc, this);
          if (encoding.length(enc) > 1) ws.send(encoding.toUint8Array(enc));
          if (mt === syncProtocol.messageYjsSyncStep2) this.syncedResolve();
        } else if (type === MSG_AUTH) {
          authProtocol.readAuthMessage(dec, this.doc, (_d, reason) => this.denied.push(reason));
        }
      });
      // like y-websocket: local edits are sent as sync update messages
      this.doc.on("update", (update: Uint8Array, origin: unknown) => {
        if (origin === this || ws.readyState !== WebSocket.OPEN) return;
        const e = encoding.createEncoder(); encoding.writeVarUint(e, MSG_SYNC); syncProtocol.writeUpdate(e, update); ws.send(encoding.toUint8Array(e));
      });
    });
  }

  close() { try { this.ws.close(1000); } catch { /* already closed */ } this.doc.destroy(); }
}
