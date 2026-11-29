import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import * as authProtocol from "y-protocols/auth";
import type { AwarenessState, ClientIdentity } from "@typst-collab/shared";

export type ConnectionStatus = "connecting" | "connected" | "disconnected";

/** Everything a workspace needs from the realtime layer. One per open project. */
export class CollabSession {
  readonly doc = new Y.Doc();
  readonly provider: WebsocketProvider;
  private status: ConnectionStatus = "connecting";
  /** `read-only:<role>` from the server: it refuses this connection's writes. */
  private denied: string | null = null;
  /** Close code 4401/4403/4404: the server ended this connection for good. */
  private closedCode: number | null = null;
  /** The reason string of that close (`revoked`, `expired`, `disabled`, `access-lost`, or a descriptive text). */
  private closedWhy = "";
  private synced = false;
  private listeners = new Set<() => void>();
  /** Told about every permission-denied message (the snapshot string only changes when the reason does, and the server repeats the same one). */
  private deniedListeners = new Set<(reason: string) => void>();
  /** Bumped on every status/sync change so React can subscribe cheaply. */
  private version = 0;

  constructor(readonly projectId: string, identity: ClientIdentity) {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    this.provider = new WebsocketProvider(`${proto}://${location.host}/ws/yjs`, projectId, this.doc, { connect: true, maxBackoffTime: 8000 });
    this.setIdentity(identity, null);
    this.provider.on("status", ({ status }: { status: ConnectionStatus }) => { this.status = status; this.emit(); });
    this.provider.on("sync", (s: boolean) => { this.synced = s; this.emit(); });
    // accounts mode: the server tells read-only roles that their writes are dropped (y-protocols "permission denied")
    this.provider.messageHandlers[2] = (_enc, dec, p) => authProtocol.readAuthMessage(dec, p.doc, (_doc, reason) => { this.denied = reason; this.emit(); this.deniedListeners.forEach((l) => l(reason)); });
    // y-websocket stops reconnecting on 4400-4499 and reports it here
    this.provider.on("closed", (e: { code: number; reason?: string }) => { if (e.code === 4401 || e.code === 4403 || e.code === 4404 || e.code === 4429) { this.closedCode = e.code; this.closedWhy = e.reason ?? ""; this.emit(); } });
  }

  get awareness() { return this.provider.awareness; }
  get connection() { return this.status; }
  get isSynced() { return this.synced; }
  get readOnlyReason() { return this.denied; }
  get closeCode() { return this.closedCode; }
  get closeReason() { return this.closedWhy; }
  get clientId() { return this.doc.clientID; }

  onDenied(fn: (reason: string) => void) { this.deniedListeners.add(fn); return () => { this.deniedListeners.delete(fn); }; }

  /** After a 4429 (too many connections) nothing reconnects by itself: the person decides, once they closed a tab. */
  retry() { this.closedCode = null; this.closedWhy = ""; this.emit(); this.provider.connect(); }

  setIdentity(user: ClientIdentity, file: string | null | undefined) {
    const state: AwarenessState = { user, file: file ?? null };
    const cur = this.awareness.getLocalState() as Partial<AwarenessState> | null;
    this.awareness.setLocalState({ ...cur, ...state });
  }

  setFile(file: string | null) {
    this.awareness.setLocalStateField("file", file);
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };
  snapshot = () => { void this.version; return `${this.status}|${this.synced}|${this.denied ?? ""}|${this.closedCode ?? ""}|${this.closedWhy}`; };
  private emit() { this.version++; this.listeners.forEach((l) => l()); }

  destroy() {
    this.awareness.setLocalState(null);
    this.provider.destroy();
    this.doc.destroy();
    this.listeners.clear();
  }
}
