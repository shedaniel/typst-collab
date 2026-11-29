import { createMiddleware } from "hono/factory";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as syncProtocol from "y-protocols/sync";
import { applyAwarenessUpdate, encodeAwarenessUpdate, removeAwarenessStates } from "y-protocols/awareness";
import type { DocConn, DocManager, LoadedDoc } from "./docs";
import type { ProjectsRepo } from "./repo";
import { log } from "./log";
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
    for (const c of l.conns) c.send(msg);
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
            case MSG_AWARENESS:
              applyAwarenessUpdate(l.awareness, decoding.readVarUint8Array(dec), conn);
              break;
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
