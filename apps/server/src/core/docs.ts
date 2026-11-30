import type { Database } from "bun:sqlite";
import * as Y from "yjs";
import { Awareness, applyAwarenessUpdate } from "y-protocols/awareness";
import * as encoding from "lib0/encoding";
import { getAssets, getDirs, getFiles, getMainFile, getMeta, DEFAULT_MAIN_FILE, type ClientIdentity } from "@typst-collab/shared";
import type { ChangeEvent } from "../context";
import { agentClientId, newAgentClients, registerAgentClient } from "./agent-clients";
import { NotFoundError } from "./errors";
import { log } from "./log";
import type { ProjectsRepo } from "./repo";

/** A websocket peer attached to a doc (see yjs-ws.ts). */
export interface DocConn {
  send(data: Uint8Array): void;
  close(code: number, reason: string): void;
  /** Awareness client ids this peer has announced (removed again on disconnect). */
  controlled: Set<number>;
  /** `SHOW_IPS`: this peer may not see other people's addresses (stripped from awareness sent to it). */
  hideIps?: boolean;
}

export type Actor = ClientIdentity | null | undefined;

export interface DocManagerOptions {
  /** How long an unreferenced doc stays in memory. */
  evictAfterMs?: number;
  /** Idle time after the last update before the update log is compacted. */
  compactAfterMs?: number;
  /** Called just before an idle doc is dropped (auto-snapshot hook). */
  beforeEvict?: (doc: LoadedDoc) => void;
  /** Called once a doc has been loaded from SQL (install observers here). */
  onLoad?: (doc: LoadedDoc) => void;
  /** Called whenever the SQL mirror of a doc's metadata is refreshed (usage accounting hangs here). */
  onMeta?: (doc: LoadedDoc) => void;
}

export class LoadedDoc {
  readonly doc = new Y.Doc();
  readonly awareness = new Awareness(this.doc);
  readonly conns = new Set<DocConn>();
  readonly listeners = new Set<(e: ChangeEvent) => void>();
  readonly agents = new Map<string, { clientId: number; timer: ReturnType<typeof setTimeout> }>();
  /** Per-agent virtual Yjs client ids for attribution (see agent-clients.ts). */
  readonly agentClients = newAgentClients();
  /** The server's own Yjs client id (restored after every agent transaction). */
  readonly serverClientId = this.doc.clientID;
  refs = 0;
  rows = 0;
  /** Attribution of the synchronous server-side write in progress. */
  actor: ClientIdentity | null = null;
  lastEditor: ClientIdentity | null = null;
  lastUpdateAt = 0;
  metaDirty = false;
  /** Last time the auto-snapshot check ran (or produced a snapshot). */
  snapshotAt = 0;
  /** Set by yjs-ws.ts once the broadcast handlers are installed. */
  bound = false;
  timers: { meta?: Timer; compact?: Timer; evict?: Timer } = {};
  constructor(readonly id: string) {
    this.awareness.setLocalState(null);
  }
}
type Timer = ReturnType<typeof setTimeout>;

/** Loads project Y.Docs from the SQLite update log, persists every update, compacts and evicts idle docs. */
export class DocManager {
  private docs = new Map<string, LoadedDoc>();
  private stmts;
  private opts: Required<Omit<DocManagerOptions, "beforeEvict" | "onLoad" | "onMeta">> & Pick<DocManagerOptions, "beforeEvict" | "onLoad" | "onMeta">;

  constructor(private db: Database, private repo: ProjectsRepo, opts: DocManagerOptions = {}) {
    this.opts = { evictAfterMs: opts.evictAfterMs ?? 30_000, compactAfterMs: opts.compactAfterMs ?? 10_000, beforeEvict: opts.beforeEvict, onLoad: opts.onLoad, onMeta: opts.onMeta };
    this.stmts = {
      load: db.query<{ data: Uint8Array }, [string]>("SELECT data FROM yjs_updates WHERE project_id = ? ORDER BY id"),
      insert: db.query("INSERT INTO yjs_updates (project_id, data) VALUES (?, ?)"),
      clear: db.query("DELETE FROM yjs_updates WHERE project_id = ?"),
    };
  }

  peek = (id: string) => this.docs.get(id);
  loaded = () => [...this.docs.values()];

  /** Load (or reuse) the doc and take a reference; pair with `release`. Throws NotFoundError for unknown projects. */
  acquire(id: string): LoadedDoc {
    let l = this.docs.get(id);
    if (!l) {
      if (!this.repo.exists(id)) throw new NotFoundError(`Project ${id} not found`);
      l = this.load(id);
    }
    clearTimeout(l.timers.evict);
    l.timers.evict = undefined;
    l.refs++;
    return l;
  }

  release(l: LoadedDoc) {
    l.refs = Math.max(0, l.refs - 1);
    if (l.refs === 0 && this.docs.get(l.id) === l) {
      l.timers.evict = setTimeout(() => this.evict(l), this.opts.evictAfterMs);
      l.timers.evict.unref?.();
    }
  }

  /**
   * Run `fn` in one Y transaction with the given origin, attributing it to `actor`. Agent actors write with their own virtual Yjs
   * client id (outermost transaction only) so blame shows which agent wrote the text; `opts.serverClient` keeps the server's id
   * (e.g. template text of a project an agent creates).
   */
  transact<T>(l: LoadedDoc, origin: "server" | "restore", actor: Actor, fn: (tr: Y.Transaction) => T, opts: { serverClient?: boolean } = {}): T {
    l.actor = actor ?? null;
    const doc = l.doc as Y.Doc & { _transaction: unknown };
    const agent = actor?.kind === "agent" && !opts.serverClient && doc._transaction === null ? actor : null;
    let virtual = 0;
    try {
      if (agent) {
        virtual = agentClientId(l.doc, l.agentClients, l.id, agent, l.serverClientId, l.awareness.getStates().keys());
        l.doc.clientID = virtual;
      }
      return l.doc.transact((tr) => {
        if (agent) registerAgentClient(l.doc, l.agentClients, virtual, agent);
        return fn(tr);
      }, origin);
    } finally {
      if (agent) l.doc.clientID = l.serverClientId;
      l.actor = null;
    }
  }

  private load(id: string): LoadedDoc {
    const l = new LoadedDoc(id);
    const rows = this.stmts.load.all(id);
    l.doc.transact(() => { for (const r of rows) Y.applyUpdate(l.doc, r.data); }, "load");
    l.rows = rows.length;
    if (rows.length > 1) this.scheduleCompact(l);
    l.doc.on("update", (update: Uint8Array, origin: unknown) => this.onUpdate(l, update, origin));
    this.wireChangeEvents(l);
    this.docs.set(id, l);
    try { this.opts.onLoad?.(l); } catch (e) { log.warn("onLoad hook failed", { project: id, error: e }); }
    log.debug("doc loaded", { project: id, updates: rows.length });
    return l;
  }

  private onUpdate(l: LoadedDoc, update: Uint8Array, origin: unknown) {
    if (origin === "load") return;
    try {
      this.stmts.insert.run(l.id, update);
      l.rows++;
    } catch (e) {
      log.error("failed to persist yjs update", { project: l.id, error: e });
    }
    const actor = this.actorOf(l, origin);
    if (actor) l.lastEditor = actor;
    l.lastUpdateAt = Date.now();
    l.metaDirty = true;
    l.timers.meta ??= setTimeout(() => this.syncMeta(l), 1000);
    l.timers.meta.unref?.();
    if (l.rows >= 500) queueMicrotask(() => this.compact(l));
    else this.scheduleCompact(l);
  }

  /** Who caused a transaction with this origin: the server-side actor for string origins, else the websocket peer's awareness identity. */
  actorOf(l: LoadedDoc, origin: unknown): ClientIdentity | null {
    return typeof origin === "string" ? l.actor : this.connIdentity(l, origin as DocConn);
  }

  /** Identity announced by the peer that produced an update (via its awareness state). */
  private connIdentity(l: LoadedDoc, conn: DocConn): ClientIdentity | null {
    if (!conn?.controlled) return null;
    for (const id of conn.controlled) {
      const user = (l.awareness.getStates().get(id) as { user?: ClientIdentity } | undefined)?.user;
      if (user?.name) return user;
    }
    return null;
  }

  private scheduleCompact(l: LoadedDoc) {
    clearTimeout(l.timers.compact);
    l.timers.compact = setTimeout(() => this.compact(l), this.opts.compactAfterMs);
    l.timers.compact.unref?.();
  }

  /** Replace the update log with one snapshot of the current state. */
  compact(l: LoadedDoc) {
    clearTimeout(l.timers.compact);
    if (l.rows <= 1 || this.docs.get(l.id) !== l) return;
    try {
      const state = Y.encodeStateAsUpdate(l.doc);
      this.db.transaction(() => { this.stmts.clear.run(l.id); this.stmts.insert.run(l.id, state); })();
      l.rows = 1;
    } catch (e) {
      log.error("yjs compaction failed", { project: l.id, error: e });
    }
  }

  /** Mirror derived metadata (updatedAt, file count, main file, last editor) into SQL. */
  syncMeta(l: LoadedDoc) {
    clearTimeout(l.timers.meta);
    l.timers.meta = undefined;
    if (!l.metaDirty) return;
    l.metaDirty = false;
    try {
      this.repo.touch(l.id, {
        updatedAt: l.lastUpdateAt,
        fileCount: getFiles(l.doc).size + getAssets(l.doc).size,
        mainFile: getMainFile(l.doc) || DEFAULT_MAIN_FILE,
        lastEditor: l.lastEditor,
      });
      this.opts.onMeta?.(l);
    } catch (e) {
      log.error("project meta sync failed", { project: l.id, error: e });
    }
  }

  /** Make SQL metadata current for every loaded doc (cheap; call before reading project rows). */
  flushMeta() {
    for (const l of this.docs.values()) if (l.metaDirty) this.syncMeta(l);
  }

  private wireChangeEvents(l: LoadedDoc) {
    const emit = (e: ChangeEvent) => { for (const fn of l.listeners) { try { fn(e); } catch (err) { log.warn("change listener failed", { error: err }); } } };
    const originOf = (o: unknown): "client" | "server" | "restore" => (o === "server" || o === "restore" ? o : "client");
    const files = getFiles(l.doc);
    files.observeDeep((events) => {
      const seen = new Set<string>();
      const once = (k: string, e: ChangeEvent) => { if (!seen.has(k)) { seen.add(k); emit(e); } };
      for (const ev of events) {
        const origin = originOf(ev.transaction.origin);
        if (ev.target === files) {
          for (const [path, ch] of ev.changes.keys) {
            once("tree", { kind: "tree" });
            if (ch.action !== "delete") once("t:" + path, { kind: "text", path, origin });
          }
        } else if (ev.target instanceof Y.Text) {
          const path = ev.path[0];
          if (typeof path === "string") once("t:" + path, { kind: "text", path, origin });
        }
      }
    });
    getAssets(l.doc).observe((ev) => { for (const path of ev.keysChanged) emit({ kind: "asset", path }); });
    getDirs(l.doc).observe(() => emit({ kind: "tree" }));
    getMeta(l.doc).observe((ev) => { if (ev.keysChanged.has("mainFile")) emit({ kind: "tree" }); });
  }

  private evict(l: LoadedDoc) {
    if (l.refs > 0 || this.docs.get(l.id) !== l) return;
    try { this.opts.beforeEvict?.(l); } catch (e) { log.warn("beforeEvict failed", { project: l.id, error: e }); }
    this.compact(l);
    this.syncMeta(l);
    this.dispose(l);
    log.debug("doc evicted", { project: l.id });
  }

  private dispose(l: LoadedDoc) {
    for (const t of Object.values(l.timers)) clearTimeout(t);
    for (const a of l.agents.values()) clearTimeout(a.timer);
    this.docs.delete(l.id);
    l.awareness.destroy();
    l.doc.destroy();
  }

  /** Drop a deleted project's doc without persisting; disconnects its peers. */
  destroy(id: string) {
    const l = this.docs.get(id);
    if (!l) return;
    for (const c of [...l.conns]) c.close(4404, "project deleted");
    this.dispose(l);
  }

  /** Flush everything (graceful shutdown). */
  shutdown() {
    for (const l of [...this.docs.values()]) {
      try { this.opts.beforeEvict?.(l); } catch (e) { log.warn("beforeEvict failed", { project: l.id, error: e }); }
      for (const c of [...l.conns]) c.close(1001, "server shutting down");
      this.compact(l);
      this.syncMeta(l);
      this.dispose(l);
    }
  }

  /** Names currently present in any awareness (used to hand out unique random identities). */
  connectedNames(): string[] {
    const names: string[] = [];
    for (const l of this.docs.values()) {
      for (const s of l.awareness.getStates().values()) {
        const n = (s as { user?: { name?: string } }).user?.name;
        if (n) names.push(n);
      }
    }
    return names;
  }

  /** Show `identity` as a transient collaborator on a loaded doc; vanishes `ttlMs` after the last call. */
  announce(id: string, identity: ClientIdentity, opts: { file?: string; ttlMs?: number } = {}) {
    const l = this.docs.get(id);
    if (!l || l.conns.size === 0) return;
    const ttl = Math.min(Math.max(opts.ttlMs ?? 8000, 1000), 25_000); // < awareness outdatedTimeout (30s)
    const key = identity.name;
    let entry = l.agents.get(key);
    if (!entry) {
      let clientId: number;
      do { clientId = crypto.getRandomValues(new Uint32Array(1))[0]!; } while (clientId === 0 || l.awareness.meta.has(clientId));
      entry = { clientId, timer: undefined as unknown as Timer };
      l.agents.set(key, entry);
    }
    clearTimeout(entry.timer);
    const set = (state: object | null) => {
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, 1);
      encoding.writeVarUint(enc, entry!.clientId);
      encoding.writeVarUint(enc, (l.awareness.meta.get(entry!.clientId)?.clock ?? 0) + 1);
      encoding.writeVarString(enc, JSON.stringify(state));
      applyAwarenessUpdate(l.awareness, encoding.toUint8Array(enc), "announce");
    };
    set({ user: { ...identity, kind: "agent" }, file: opts.file ?? null });
    entry.timer = setTimeout(() => { if (this.docs.get(id) === l) set(null); l.agents.delete(key); }, ttl);
    entry.timer.unref?.();
  }
}
