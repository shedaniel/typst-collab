import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import * as authProtocol from "y-protocols/auth";
import type { AwarenessState, ClientIdentity } from "@typst-collab/shared";
import { saneAwarenessUser } from "~/lib/identitySafe";

/** Close codes after which nothing reconnects by itself: not signed in, forbidden, gone, or a per-user / per-address cap (the person decides). 4408 and everything else does. */
export const shouldReconnect = (code: number) => !(code === 4401 || code === 4403 || code === 4404 || code === 4429);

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
  /** When the server dropped this peer as a slow consumer (4408), newest last. */
  private slowCloses: number[] = [];
  private quiet = false;
  private listeners = new Set<() => void>();
  /** Told about every permission-denied message (the snapshot string only changes when the reason does, and the server repeats the same one). */
  private deniedListeners = new Set<(reason: string) => void>();
  /** Bumped on every status/sync change so React can subscribe cheaply. */
  private version = 0;

  constructor(readonly projectId: string, identity: ClientIdentity) {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    this.provider = new WebsocketProvider(`${proto}://${location.host}/ws/yjs`, projectId, this.doc, {
      connect: true, maxBackoffTime: 8000,
      // y-websocket treats all of 4400-4499 as permanent. 4408 (`slow_consumer`: this peer did not read fast enough) is not: it reconnects and resyncs.
      shouldReconnect: (e) => shouldReconnect(e.code),
    });
    this.setIdentity(identity, null);
    // other people's awareness states are written by them (the server stamps accounts, but not the colours of a viewer or an old client):
    // y-codemirror.next puts `user.color` / `colorLight` straight into the CSS of their cursor, so make every remote state safe in place.
    // This listener is registered before the editor's, so it always runs first.
    const sane = (ids: number[]) => {
      for (const id of ids) {
        if (id === this.awareness.clientID) continue;
        const st = this.awareness.getStates().get(id) as { user?: Record<string, unknown> } | undefined;
        const u = st?.user;
        if (!u || typeof u !== "object") continue;
        const fixed = saneAwarenessUser(u);
        if (fixed) st!.user = fixed;
      }
    };
    this.awareness.on("change", (c: { added: number[]; updated: number[] }) => sane([...c.added, ...c.updated]));
    this.awareness.on("update", (c: { added: number[]; updated: number[] }) => sane([...c.added, ...c.updated]));
    this.provider.on("status", ({ status }: { status: ConnectionStatus }) => { this.status = status; if (status === "connected") this.quiet = false; this.emit(); });
    // 4408: reconnect without fuss. Only when it repeats (twice within a minute) is the "reconnecting" state shown.
    this.provider.on("connection-close", (ev: CloseEvent | null) => {
      if (!ev || ev.code !== 4408) return;
      const now = Date.now();
      this.slowCloses = [...this.slowCloses.filter((t) => now - t < 60_000), now];
      this.quiet = this.slowCloses.length < 2;
      this.emit();
    });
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
  /** The last drop was a one-off 4408: nothing to show while it reconnects. */
  get isQuiet() { return this.quiet; }
  /** 4408 closes in the last minute (2 or more: it keeps happening). */
  get slowRepeats() { const now = Date.now(); return this.slowCloses.filter((t) => now - t < 60_000).length; }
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
  snapshot = () => { void this.version; return `${this.status}|${this.synced}|${this.denied ?? ""}|${this.closedCode ?? ""}|${this.quiet ? 1 : 0}|${this.closedWhy}`; };
  private emit() { this.version++; this.listeners.forEach((l) => l()); }

  destroy() {
    this.awareness.setLocalState(null);
    this.provider.destroy();
    this.doc.destroy();
    this.listeners.clear();
  }
}
