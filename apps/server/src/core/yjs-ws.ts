import { createMiddleware } from "hono/factory";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as authProtocol from "y-protocols/auth";
import * as syncProtocol from "y-protocols/sync";
import { applyAwarenessUpdate, encodeAwarenessUpdate, removeAwarenessStates } from "y-protocols/awareness";
import { YJS_MSG_AUTH, YJS_READ_ONLY_PREFIX, WS_CLOSE } from "@typst-collab/shared";
import type { AuthService } from "../auth/service";
import { watchAccess, wsAccess, wsAccessFor, wsTuning, type WsAccess } from "../auth/ws";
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

type AwarenessEntry = { id: number; clock: number; state: unknown };
const readAwareness = (update: Uint8Array): AwarenessEntry[] => {
  const dec = decoding.createDecoder(update);
  const out: AwarenessEntry[] = [];
  for (let n = decoding.readVarUint(dec); n > 0; n--) {
    const id = decoding.readVarUint(dec), clock = decoding.readVarUint(dec), raw = decoding.readVarString(dec);
    out.push({ id, clock, state: JSON.parse(raw) });
  }
  return out;
};
const writeAwareness = (list: { id: number; clock: number; json: string }[]) => {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, list.length);
  for (const x of list) { encoding.writeVarUint(e, x.id); encoding.writeVarUint(e, x.clock); encoding.writeVarString(e, x.json); }
  return encoding.toUint8Array(e);
};

/** Awareness message for `clients`; with `hideIps` every `user.ip` is removed (SHOW_IPS for recipients who may not see addresses). */
const awarenessMessage = (l: LoadedDoc, clients: number[], hideIps = false) => {
  let update = encodeAwarenessUpdate(l.awareness, clients);
  if (hideIps) update = stripAwarenessIps(update);
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, MSG_AWARENESS);
  encoding.writeVarUint8Array(e, update);
  return encoding.toUint8Array(e);
};

export function stripAwarenessIps(update: Uint8Array): Uint8Array {
  return writeAwareness(readAwareness(update).map((x) => {
    const s = x.state as { user?: { ip?: unknown } } | null;
    if (s && typeof s === "object" && s.user && typeof s.user === "object" && "ip" in s.user) {
      const { ip: _ip, ...user } = s.user;
      return { id: x.id, clock: x.clock, json: JSON.stringify({ ...s, user }) };
    }
    return { id: x.id, clock: x.clock, json: JSON.stringify(x.state) };
  }));
}

/** What the server writes into every awareness state of a connection. `user` = forced identity fields (accounts mode). */
export interface AwarenessStamp {
  ip: string | undefined;
  user?: Record<string, unknown>;
}

/**
 * Force the server-known facts into the awareness states of an update: `user.ip` always (clients cannot be trusted to report it),
 * and in `accounts` mode also `user.{name,icon,color,userId,kind}` from the signed-in account (a user object is created when absent).
 * Entries rejected by `accept` are dropped: y-websocket clients reflect every awareness update they receive back to the
 * server, so a connection may only speak for client ids it owns (otherwise it would stamp *its* identity onto other people).
 * `stamped` is applied/broadcast; `echo` (clock + 1, only when something was corrected) goes back to the sender, because a
 * y-protocols client ignores updates for its own client id unless the clock is newer.
 */
export function stampAwareness(update: Uint8Array, stamp: AwarenessStamp, accept: (clientId: number) => boolean = () => true): { stamped: Uint8Array; echo: Uint8Array | null } {
  const entries: { id: number; clock: number; raw: string; fixed: string | null }[] = [];
  for (const { id, clock, state } of readAwareness(update)) {
    if (!accept(id)) continue;
    const raw = JSON.stringify(state);
    let fixed: string | null = null;
    if (state && typeof state === "object" && !Array.isArray(state)) {
      const s = state as { user?: Record<string, unknown> };
      const hasUser = !!s.user && typeof s.user === "object" && !Array.isArray(s.user);
      if (hasUser || stamp.user) {
        const user: Record<string, unknown> = hasUser ? s.user! : {};
        let changed = !hasUser;
        for (const [k, v] of Object.entries(stamp.user ?? {})) if (user[k] !== v) { user[k] = v; changed = true; }
        if (user.ip !== stamp.ip) { if (stamp.ip === undefined) delete user.ip; else user.ip = stamp.ip; changed = true; }
        if (changed) { s.user = user; fixed = JSON.stringify(s); }
      }
    }
    entries.push({ id, clock, raw, fixed });
  }
  const corrected = entries.filter((x) => x.fixed !== null);
  return {
    stamped: writeAwareness(entries.map((x) => ({ id: x.id, clock: x.clock, json: x.fixed ?? x.raw }))),
    echo: corrected.length ? writeAwareness(corrected.map((x) => ({ id: x.id, clock: x.clock + 1, json: x.fixed! }))) : null,
  };
}

/** Back-compat shim: only the address is forced (none mode). */
export function stampIp(update: Uint8Array, ip: string | undefined, accept: (clientId: number) => boolean = () => true) {
  return stampAwareness(update, { ip }, accept);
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
    const ids = [...added, ...updated, ...removed];
    const full = awarenessMessage(l, ids);
    let hidden: Uint8Array | undefined;
    for (const c of l.conns) if (c !== origin) c.send(c.hideIps ? (hidden ??= awarenessMessage(l, ids, true)) : full); // the sender's own copy is handled in onMessage
  });
}

/** y-protocols auth "permission denied" message: tells an unmodified y-websocket client it is read-only (`read-only:<role>`). */
export const readOnlyNotice = (role: string) => {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, YJS_MSG_AUTH);
  authProtocol.writePermissionDenied(e, `${YJS_READ_ONLY_PREFIX}${role}`);
  return encoding.toUint8Array(e);
};


/**
 * y-websocket compatible endpoint: `new WebsocketProvider("<origin>/ws/yjs", projectId, doc)`.
 *
 * `accounts` mode: the upgrade is authorised first (nothing is loaded for a denied caller); denied callers are accepted and closed with
 * 4401 (not signed in) / 4403 (forbidden, setup required) / 4404 (no such project or no access). Viewer and commenter connections are
 * read-only: sync step 2 and update messages from them are dropped (step 1, awareness and queries still work) and the client gets a
 * y-protocols auth "permission denied" message with reason `read-only:<role>`. Awareness identity is stamped from the account.
 */
export function yjsWsHandlers(docs: DocManager, repo: ProjectsRepo, auth?: AuthService) {
  const guard = createMiddleware(async (c, next) => {
    const projectId = c.req.param("projectId") ?? "";
    const a = auth && auth.mode === "accounts" ? wsAccess(auth, c, projectId) : null;
    if (a && !a.ok) return next(); // the upgrade handler closes the socket with a policy code
    if (!repo.exists(projectId)) return c.json({ error: { code: "not_found", message: "Project not found" } }, 404);
    await next();
  });

  const upgrade = upgradeWebSocket((c) => {
    const projectId = c.req.param("projectId")!;
    const server = (c.env as { server?: unknown } | undefined)?.server;
    const accounts = !!auth && auth.mode === "accounts";
    let access: WsAccess = auth ? wsAccess(auth, c, projectId) : { ok: true, principal: undefined as never, role: "owner", canWrite: true };
    const principal = auth ? auth.principalOf(c.req.raw, server) : undefined;
    const rawIp = auth ? auth.clientIp(c.req.raw, server) : ipFromRequest(c.req.raw, server);
    const showIps = auth?.config.showIps ?? "everyone";
    const stamp: AwarenessStamp | null = principal && access.ok
      ? { ip: showIps === "none" ? undefined : rawIp, ...(accounts ? { user: { name: principal.identity.name, icon: principal.identity.icon, color: principal.identity.color, userId: principal.userId, kind: "human" } } : {}) }
      : null;
    let l: LoadedDoc | undefined;
    let conn: DocConn | undefined;
    let stopWatch = () => {};
    let lastCheck = Date.now();
    let lastNotice = 0;

    const notice = (role: string) => {
      const now = Date.now();
      if (conn && now - lastNotice >= wsTuning.noticeEveryMs) { lastNotice = now; conn.send(readOnlyNotice(role)); }
    };
    /** Re-validate the session/role (cheap SQLite lookups); close when access was lost. */
    const revalidate = (ws: { close(code?: number, reason?: string): void }) => {
      if (!auth || !accounts || !access.ok) return;
      lastCheck = Date.now();
      const next = wsAccessFor(auth, auth.refresh(access.principal), projectId);
      if (!next.ok) { access = next; ws.close(next.code, next.reason); return; }
      if (next.role !== access.role) { access = next; if (!next.canWrite) notice(next.role); }
    };

    return {
      onOpen(_evt, ws) {
        if (!access.ok) { ws.close(access.code, access.reason); return; }
        try {
          l = docs.acquire(projectId);
        } catch {
          ws.close(WS_CLOSE.notFound, "project not found");
          return;
        }
        const doc = l;
        bind(doc);
        conn = {
          controlled: new Set(),
          hideIps: !!auth && !!principal && !auth.canSeeIps(principal),
          send(data) { try { ws.send(data as Uint8Array<ArrayBuffer>); } catch { /* socket closing */ } },
          close(code, reason) { try { ws.close(code, reason); } catch { /* already closed */ } },
        };
        doc.conns.add(conn);
        conn.send(syncMessage((e) => syncProtocol.writeSyncStep1(e, doc.doc)));
        const states = [...doc.awareness.getStates().keys()];
        if (states.length) conn.send(awarenessMessage(doc, states, conn.hideIps));
        if (!access.canWrite) notice(access.role);
        if (auth && access.ok) stopWatch = watchAccess(auth, access, projectId, (next) => { if (!next.ok) { access = next; ws.close(next.code, next.reason); } else { access = next; if (!next.canWrite) notice(next.role); } });
      },
      onMessage(evt, ws) {
        if (!l || !conn || typeof evt.data === "string" || !access.ok) return;
        if (accounts && Date.now() - lastCheck > wsTuning.messageRecheckMs) { revalidate(ws); if (!access.ok) return; }
        try {
          const dec = decoding.createDecoder(new Uint8Array(evt.data as ArrayBuffer));
          switch (decoding.readVarUint(dec)) {
            case MSG_SYNC: {
              // viewers/commenters may read (sync step 1) but never write (step 2 / update): drop those and tell the client
              if (!access.canWrite && decoding.peekVarUint(dec) !== syncProtocol.messageYjsSyncStep1) { notice(access.role); break; }
              const enc = encoding.createEncoder();
              encoding.writeVarUint(enc, MSG_SYNC);
              syncProtocol.readSyncMessage(dec, enc, l.doc, conn);
              if (encoding.length(enc) > 1) conn.send(encoding.toUint8Array(enc));
              break;
            }
            case MSG_AWARENESS: {
              const owned = conn.controlled;
              const { stamped, echo } = stampAwareness(decoding.readVarUint8Array(dec), stamp ?? { ip: rawIp }, (id) => owned.has(id) || !l!.awareness.getStates().has(id));
              applyAwarenessUpdate(l.awareness, stamped, conn);
              if (echo) {
                const e = encoding.createEncoder();
                encoding.writeVarUint(e, MSG_AWARENESS);
                encoding.writeVarUint8Array(e, conn.hideIps ? stripAwarenessIps(echo) : echo);
                conn.send(encoding.toUint8Array(e));
              }
              break;
            }
            case MSG_QUERY_AWARENESS:
              conn.send(awarenessMessage(l, [...l.awareness.getStates().keys()], conn.hideIps));
              break;
          }
        } catch (e) {
          log.warn("bad yjs message", { project: projectId, error: e });
          ws.close(1003, "malformed message");
        }
      },
      onClose() {
        stopWatch();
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
