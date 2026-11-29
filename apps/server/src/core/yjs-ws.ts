import { createMiddleware } from "hono/factory";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as syncProtocol from "y-protocols/sync";
import { applyAwarenessUpdate, encodeAwarenessUpdate, removeAwarenessStates } from "y-protocols/awareness";
import type { DocConn, DocManager, LoadedDoc } from "./docs";
import type { ProjectsRepo } from "./repo";
import { log } from "./log";
import { ipFromRequest } from "./identity";
import { upgradeWebSocket } from "./ws";

// y-websocket message types
const MSG_SYNC = 0, MSG_AWARENESS = 1, MSG_QUERY_AWARENESS = 3;

const syncMessage = (fn: (e: encoding.Encoder) => void) => {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, MSG_SYNC);
  fn(e);
  return encoding.toUint8Array(e);
};
const awarenessMessage = (l: LoadedDoc, clients: number[]) => {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, MSG_AWARENESS);
  encoding.writeVarUint8Array(e, encodeAwarenessUpdate(l.awareness, clients));
  return encoding.toUint8Array(e);
};

/**
 * Force `state.user.ip` to the connection's real address in an awareness update (clients cannot be trusted to report it).
 * Entries rejected by `accept` are dropped: y-websocket clients reflect every awareness update they receive back to the
 * server, so a connection may only speak for client ids it owns (otherwise it would stamp *its* IP onto other people).
 * `stamped` is applied/broadcast; `echo` (clock + 1, only when something was corrected) goes back to the sender, because a
 * y-protocols client ignores updates for its own client id unless the clock is newer.
 */
export function stampIp(update: Uint8Array, ip: string | undefined, accept: (clientId: number) => boolean = () => true): { stamped: Uint8Array; echo: Uint8Array | null } {
  const dec = decoding.createDecoder(update);
  const entries: { id: number; clock: number; raw: string; fixed: string | null }[] = [];
  for (let n = decoding.readVarUint(dec); n > 0; n--) {
    const id = decoding.readVarUint(dec), clock = decoding.readVarUint(dec), raw = decoding.readVarString(dec);
    if (!accept(id)) continue;
    const state = JSON.parse(raw) as { user?: { ip?: string } } | null;
    let fixed: string | null = null;
    const user = state && typeof state === "object" ? state.user : undefined;
    if (user && typeof user === "object" && !Array.isArray(user) && user.ip !== ip) {
      if (ip === undefined) delete user.ip; else user.ip = ip;
      fixed = JSON.stringify(state);
    }
    entries.push({ id, clock, raw, fixed });
  }
  const encode = (list: { id: number; clock: number; json: string }[]) => {
    const e = encoding.createEncoder();
    encoding.writeVarUint(e, list.length);
    for (const x of list) { encoding.writeVarUint(e, x.id); encoding.writeVarUint(e, x.clock); encoding.writeVarString(e, x.json); }
    return encoding.toUint8Array(e);
  };
  const corrected = entries.filter((x) => x.fixed !== null);
  return {
    stamped: encode(entries.map((x) => ({ id: x.id, clock: x.clock, json: x.fixed ?? x.raw }))),
    echo: corrected.length ? encode(corrected.map((x) => ({ id: x.id, clock: x.clock + 1, json: x.fixed! }))) : null,
  };
}

/** Install doc -> peers broadcast handlers once per loaded doc. */
function bind(l: LoadedDoc) {
  if (l.bound) return;
  l.bound = true;
  l.doc.on("update", (update: Uint8Array, origin: unknown) => {
    const msg = syncMessage((e) => syncProtocol.writeUpdate(e, update));
    for (const c of l.conns) if (c !== origin) c.send(msg);
  });
  l.awareness.on("update", ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
    const conn = origin as DocConn | null;
    if (conn && l.conns.has(conn)) {
      for (const id of added) conn.controlled.add(id);
      for (const id of removed) conn.controlled.delete(id);
    }
    const msg = awarenessMessage(l, [...added, ...updated, ...removed]);
    for (const c of l.conns) if (c !== origin) c.send(msg); // the sender's own copy is handled in onMessage
  });
}

/** y-websocket compatible endpoint: `new WebsocketProvider("<origin>/ws/yjs", projectId, doc)`. */
export function yjsWsHandlers(docs: DocManager, repo: ProjectsRepo) {
  const guard = createMiddleware(async (c, next) => {
    if (!repo.exists(c.req.param("projectId") ?? "")) return c.json({ error: { code: "not_found", message: "Project not found" } }, 404);
    await next();
  });

  const upgrade = upgradeWebSocket((c) => {
    const projectId = c.req.param("projectId")!;
    let l: LoadedDoc | undefined;
    let conn: DocConn | undefined;
    const ip = ipFromRequest(c.req.raw, (c.env as { server?: unknown } | undefined)?.server);
    return {
      onOpen(_evt, ws) {
        try {
          l = docs.acquire(projectId);
        } catch {
          ws.close(4404, "project not found");
          return;
        }
        const doc = l;
        bind(doc);
        conn = {
          controlled: new Set(),
          send(data) { try { ws.send(data as Uint8Array<ArrayBuffer>); } catch { /* socket closing */ } },
          close(code, reason) { try { ws.close(code, reason); } catch { /* already closed */ } },
        };
        doc.conns.add(conn);
        conn.send(syncMessage((e) => syncProtocol.writeSyncStep1(e, doc.doc)));
        const states = [...doc.awareness.getStates().keys()];
        if (states.length) conn.send(awarenessMessage(doc, states));
      },
      onMessage(evt, ws) {
        if (!l || !conn || typeof evt.data === "string") return;
        try {
          const dec = decoding.createDecoder(new Uint8Array(evt.data as ArrayBuffer));
          switch (decoding.readVarUint(dec)) {
            case MSG_SYNC: {
              const enc = encoding.createEncoder();
              encoding.writeVarUint(enc, MSG_SYNC);
              syncProtocol.readSyncMessage(dec, enc, l.doc, conn);
              if (encoding.length(enc) > 1) conn.send(encoding.toUint8Array(enc));
              break;
            }
            case MSG_AWARENESS: {
              const owned = conn.controlled;
              const { stamped, echo } = stampIp(decoding.readVarUint8Array(dec), ip, (id) => owned.has(id) || !l!.awareness.getStates().has(id));
              applyAwarenessUpdate(l.awareness, stamped, conn);
              if (echo) {
                const e = encoding.createEncoder();
                encoding.writeVarUint(e, MSG_AWARENESS);
                encoding.writeVarUint8Array(e, echo);
                conn.send(encoding.toUint8Array(e));
              }
              break;
            }
            case MSG_QUERY_AWARENESS:
              conn.send(awarenessMessage(l, [...l.awareness.getStates().keys()]));
              break;
          }
        } catch (e) {
          log.warn("bad yjs message", { project: projectId, error: e });
          ws.close(1003, "malformed message");
        }
      },
      onClose() {
        if (!l || !conn) return;
        l.conns.delete(conn);
        removeAwarenessStates(l.awareness, [...conn.controlled], null);
        docs.release(l);
        l = undefined;
      },
    };
  });
  return [guard, upgrade] as const;
}
