/** Minimal y-websocket-compatible client (sync step 1/2, updates, awareness) used by the edit/latency benchmarks. */
import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as awarenessProtocol from "y-protocols/awareness";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";

export class YClient {
  readonly doc = new Y.Doc();
  readonly awareness = new awarenessProtocol.Awareness(this.doc);
  ws!: WebSocket;
  synced = false;
  closed = false;
  error: string | null = null;
  bytesIn = 0;
  openedAt = 0;
  onSynced?: () => void;
  constructor(readonly base: string, readonly projectId: string, readonly name: string) {
    this.awareness.setLocalState({ user: { name, color: "#888" } });
  }
  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const t0 = performance.now();
      const ws = (this.ws = new WebSocket(`${this.base.replace(/^http/, "ws")}/ws/yjs/${this.projectId}`));
      ws.binaryType = "arraybuffer";
      const timer = setTimeout(() => { this.error = "connect timeout"; reject(new Error("connect timeout")); }, 20_000);
      ws.onopen = () => {
        this.openedAt = performance.now() - t0;
        const e = encoding.createEncoder(); encoding.writeVarUint(e, 0); syncProtocol.writeSyncStep1(e, this.doc); ws.send(encoding.toUint8Array(e));
        const a = encoding.createEncoder(); encoding.writeVarUint(a, 1); encoding.writeVarUint8Array(a, awarenessProtocol.encodeAwarenessUpdate(this.awareness, [this.doc.clientID])); ws.send(encoding.toUint8Array(a));
      };
      ws.onmessage = (ev) => {
        const data = new Uint8Array(ev.data as ArrayBuffer);
        this.bytesIn += data.byteLength;
        const dec = decoding.createDecoder(data);
        const type = decoding.readVarUint(dec);
        if (type === 0) {
          const enc = encoding.createEncoder(); encoding.writeVarUint(enc, 0);
          const mt = syncProtocol.readSyncMessage(dec, enc, this.doc, this);
          if (encoding.length(enc) > 1) ws.send(encoding.toUint8Array(enc));
          if (mt === syncProtocol.messageYjsSyncStep2 && !this.synced) { this.synced = true; clearTimeout(timer); this.onSynced?.(); resolve(); }
        } else if (type === 1) awarenessProtocol.applyAwarenessUpdate(this.awareness, decoding.readVarUint8Array(dec), this);
      };
      ws.onerror = () => { this.error ??= "ws error"; };
      ws.onclose = (e) => { this.closed = true; this.error ??= e.code === 1000 ? null : `closed ${e.code} ${e.reason}`; clearTimeout(timer); if (!this.synced) reject(new Error(this.error ?? "closed before sync")); };
      this.doc.on("update", (update: Uint8Array, origin: unknown) => {
        if (origin === this || ws.readyState !== WebSocket.OPEN) return;
        const e = encoding.createEncoder(); encoding.writeVarUint(e, 0); syncProtocol.writeUpdate(e, update); ws.send(encoding.toUint8Array(e));
      });
      this.awareness.on("update", ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
        if (origin === this || ws.readyState !== WebSocket.OPEN) return;
        const e = encoding.createEncoder(); encoding.writeVarUint(e, 1); encoding.writeVarUint8Array(e, awarenessProtocol.encodeAwarenessUpdate(this.awareness, [...added, ...updated, ...removed])); ws.send(encoding.toUint8Array(e));
      });
    });
  }
  close() { try { this.awareness.destroy(); this.ws.close(1000); } catch {} }
}
