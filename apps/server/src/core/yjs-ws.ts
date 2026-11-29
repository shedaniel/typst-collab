import { createMiddleware } from "hono/factory";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as authProtocol from "y-protocols/auth";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import { getAssets, getFiles } from "@typst-collab/shared";
import { applyAwarenessUpdate, encodeAwarenessUpdate, removeAwarenessStates } from "y-protocols/awareness";
import { YJS_MSG_AUTH, YJS_READ_ONLY_PREFIX, WS_CLOSE } from "@typst-collab/shared";
import type { AuthService } from "../auth/service";
import { refreshAuthorsOnConnect } from "../auth/profile";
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
        for (const [k, v] of Object.entries(stamp.user ?? {})) {
          if (v === undefined) { if (k in user) { delete user[k]; changed = true; } } // e.g. a guest has no userId: drop a forged one
          else if (user[k] !== v) { user[k] = v; changed = true; }
        }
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


/** y-protocols "permission denied" with a bare reason (`quota-exceeded`, `doc-too-large`, `project-size-limit`): an unmodified client just logs it. */
export const denyNotice = (reason: string) => {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, YJS_MSG_AUTH);
  authProtocol.writePermissionDenied(e, reason);
  return encoding.toUint8Array(e);
};

/** Does this sync step 2 / update message ADD content (any new struct)? Pure deletions only carry a delete set and stay allowed (freeing space). */
function addsContent(message: Uint8Array): boolean {
  try {
    const d = decoding.createDecoder(message);
    decoding.readVarUint(d); // outer type
    decoding.readVarUint(d); // sync sub-type
    return Y.decodeUpdate(decoding.readVarUint8Array(d)).structs.length > 0;
  } catch { return true; }
}

/** Keys of the text-file and asset maps (`f:<path>` / `a:<path>`); folders and packages do not count towards MAX_FILES_PER_PROJECT. */
const entryKeys = (doc: Y.Doc): Set<string> => new Set([...getFiles(doc).keys()].map((k) => `f:${k}`).concat([...getAssets(doc).keys()].map((k) => `a:${k}`)));

/**
 * MAX_FILES_PER_PROJECT on the websocket. The update is applied first (so the sender's Yjs clock chain stays intact: later edits of that
 * client are never held back by a missing update), then the entries it ADDED beyond the limit are removed again in a server transaction
 * (broadcast to everybody, the sender included, so the new file vanishes from its tree) and the client gets the `file-limit` notice. Projects
 * already above the limit are grandfathered: only updates that increase the count are reverted; editing text and removing files never are.
 */
function enforceFileLimit(docs: DocManager, l: LoadedDoc, g: { limit: number; before: Set<string> }, notify: () => void) {
  const now = entryKeys(l.doc);
  if (now.size <= g.limit || now.size <= g.before.size) return;
  const added = [...now].filter((k) => !g.before.has(k));
  if (!added.length) return;
  docs.transact(l, "server", undefined, () => {
    for (const k of added) (k.startsWith("f:") ? getFiles(l.doc) : getAssets(l.doc)).delete(k.slice(2));
  }, { serverClient: true });
  notify();
}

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
    const userStamp = (p: NonNullable<typeof principal>) => ({ name: p.identity.name, icon: p.identity.icon, color: p.identity.color, userId: p.userId, authorId: p.identity.authorId, guest: p.kind === "guest" ? true : undefined, kind: "human" });
    const stamp: AwarenessStamp | null = principal && access.ok ? { ip: showIps === "none" ? undefined : rawIp, ...(accounts ? { user: userStamp(principal) } : {}) } : null;
    let l: LoadedDoc | undefined;
    let conn: DocConn | undefined;
    let stopWatch = () => {};
    let stopIdentity = () => {};
    let releaseSlot = () => {};
    let lastCheck = Date.now();
    let lastNotice = 0;

    const notice = (role: string) => {
      const now = Date.now();
      if (conn && now - lastNotice >= wsTuning.noticeEveryMs) { lastNotice = now; conn.send(readOnlyNotice(role)); }
    };
    let lastQuotaNotice = 0;
    const quotaNotice = (reason: string) => {
      const now = Date.now();
      if (conn && now - lastQuotaNotice >= wsTuning.noticeEveryMs) { lastQuotaNotice = now; conn.send(denyNotice(reason)); }
    };
    /** Re-validate the session/role (cheap SQLite lookups); close when access was lost. */
    const revalidate = (ws: { close(code?: number, reason?: string): void }) => {
      if (!auth || !accounts || !access.ok) return;
      lastCheck = Date.now();
      const next = wsAccessFor(auth, auth.refresh(access.principal), projectId);
      if (!next.ok) { const old = access.principal; access = next; ws.close(next.code, auth.endReason(old)); return; }
      if (next.role !== access.role) { access = next; if (!next.canWrite) notice(next.role); }
    };

    /** The account changed its name / icon / colour: re-stamp this connection's awareness states and tell everybody (and the sender). */
    const restamp = () => {
      if (!auth || !accounts || !stamp || !access.ok || !l || !conn) return;
      const next = auth.refresh(access.principal);
      if (next.kind !== "user" && next.kind !== "guest") return; // access loss is handled by the watcher
      const user = userStamp(next);
      if (JSON.stringify(user) === JSON.stringify(stamp.user)) return;
      access = { ...access, principal: next };
      stamp.user = user;
      const updates: { id: number; clock: number; json: string }[] = [];
      for (const id of conn.controlled) {
        const st = l.awareness.getStates().get(id) as { user?: Record<string, unknown> } | undefined;
        if (!st) continue;
        const mergedUser: Record<string, unknown> = { ...(st.user ?? {}), ...user, ...(stamp.ip === undefined ? {} : { ip: stamp.ip }) };
        for (const [k, v] of Object.entries(mergedUser)) if (v === undefined) delete mergedUser[k];
        const merged = { ...st, user: mergedUser };
        updates.push({ id, clock: (l.awareness.meta.get(id)?.clock ?? 0) + 1, json: JSON.stringify(merged) });
      }
      if (!updates.length) return;
      const update = writeAwareness(updates);
      applyAwarenessUpdate(l.awareness, update, conn); // broadcast to the others
      const e = encoding.createEncoder();
      encoding.writeVarUint(e, MSG_AWARENESS);
      encoding.writeVarUint8Array(e, conn.hideIps ? stripAwarenessIps(update) : update);
      conn.send(encoding.toUint8Array(e)); // the sender's own client picks up the corrected entry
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
        // websocket connections per client address (MAX_WS_PER_IP)
        const slot = auth ? auth.limits.acquire("ws", rawIp) : (() => {});
        if (!slot) { docs.release(l); l = undefined; ws.close(WS_CLOSE.tooManyConnections, "too_many_connections"); return; }
        releaseSlot = slot;
        const doc = l;
        bind(doc);
        if (accounts && principal) refreshAuthorsOnConnect(docs, doc, principal.identity); // entries written under an older name / colour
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
        if (auth) stopIdentity = auth.onAccessChanged(restamp);
        if (auth && access.ok) stopWatch = watchAccess(auth, access, projectId, (next) => { if (!next.ok) { const old = access.ok ? access.principal : principal!; access = next; ws.close(next.code, auth.endReason(old)); } else { access = next; if (!next.canWrite) notice(next.role); } });
      },
      onMessage(evt, ws) {
        if (!l || !conn || typeof evt.data === "string" || !access.ok) return;
        if (accounts && Date.now() - lastCheck >= wsTuning.messageRecheckMs) { revalidate(ws); if (!access.ok) return; }
        try {
          const dec = decoding.createDecoder(new Uint8Array(evt.data as ArrayBuffer));
          switch (decoding.readVarUint(dec)) {
            case MSG_SYNC: {
              // viewers/commenters may read (sync step 1) but never write (step 2 / update): drop those and tell the client
              if (!access.canWrite && decoding.peekVarUint(dec) !== syncProtocol.messageYjsSyncStep1) { notice(access.role); break; }
              // the owner is out of space (110 %) / the document is full: edits that add content are dropped, deletions still work
              let fileGuard: { limit: number; before: Set<string> } | null = null;
              if (accounts && auth && decoding.peekVarUint(dec) !== syncProtocol.messageYjsSyncStep1) {
                const block = auth.limits.writeBlock(projectId, access.principal);
                if (block && addsContent(new Uint8Array(evt.data as ArrayBuffer))) { quotaNotice(block); break; }
                const limit = auth.limits.fileLimitFor(projectId, access.principal);
                if (limit > 0) fileGuard = { limit, before: entryKeys(l.doc) };
              }
              const enc = encoding.createEncoder();
              encoding.writeVarUint(enc, MSG_SYNC);
              syncProtocol.readSyncMessage(dec, enc, l.doc, conn);
              if (encoding.length(enc) > 1) conn.send(encoding.toUint8Array(enc));
              if (fileGuard) enforceFileLimit(docs, l, fileGuard, () => { auth!.limits.noteHit("file_limit", auth!.access.ownerOf(projectId) ?? null); quotaNotice("file-limit"); });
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
        stopIdentity();
        releaseSlot();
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
