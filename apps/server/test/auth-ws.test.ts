import { afterAll, afterEach, beforeAll, describe, expect, test , setDefaultTimeout } from "bun:test";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import * as authProtocol from "y-protocols/auth";
import * as syncProtocol from "y-protocols/sync";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { getFiles, WS_CLOSE, YJS_READ_ONLY_PREFIX } from "@typst-collab/shared";
import { serve } from "../src/core/app";
import { ROUTE_POLICY } from "../src/auth/policy";
import { wsTuning } from "../src/auth/ws";
import { makeAccounts, makeGuest, seedProject, seedUsers, type AccountsCore, type Fixture, type Who } from "./auth-helpers";
import { sleep, until } from "./helpers";

// CPU-starved CI machines: websocket round trips and argon2 can take seconds, not milliseconds
setDefaultTimeout(30_000);

let core: AccountsCore;
let server: ReturnType<typeof serve>;
let f: Fixture;
const cleanups: (() => void)[] = [];

const origin = (s = server) => `http://localhost:${s.port}`;
const wsUrl = (path: string, s = server) => `ws://localhost:${s.port}${path}`;

interface Conn { ws: WebSocket; opened: boolean; closed: Promise<{ code: number; reason: string }>; messages: Uint8Array[] }
/** A raw websocket with the given headers (Bun allows them). */
function connect(url: string, headers: Record<string, string>): Conn {
  const ws = new WebSocket(url, { headers } as never);
  ws.binaryType = "arraybuffer";
  const conn: Conn = { ws, opened: false, messages: [], closed: new Promise((r) => ws.addEventListener("close", (e) => r({ code: e.code, reason: e.reason }))) };
  ws.addEventListener("open", () => { conn.opened = true; });
  ws.addEventListener("message", (e) => { if (typeof e.data !== "string") conn.messages.push(new Uint8Array(e.data as ArrayBuffer)); });
  cleanups.push(() => { try { ws.close(); } catch { /* ignore */ } });
  return conn;
}
const closedWithin = (c: Conn, ms: number) => Promise.race([c.closed, sleep(ms).then(() => null)]);
const hdr = (who: Who | "default-admin", c: AccountsCore = core, s = server) => ({
  origin: origin(s), "x-forwarded-for": "203.0.113.5", ...(who === "anonymous" ? {} : { cookie: c.cookieFor(who === "default-admin" ? "admin" : who) }),
});

beforeAll(async () => {
  core = await makeAccounts({ modules: true });
  await seedUsers(core);
  f = await seedProject(core);
  core.auth.users.setDisabled(core.ids.dan!, true);
  server = serve(core.app, 0);
});
afterEach(() => { for (const c of cleanups.splice(0)) c(); wsTuning.recheckMs = 10_000; wsTuning.messageRecheckMs = 2000; wsTuning.noticeEveryMs = 5000; });
afterAll(() => { server.stop(true); core.cleanup(); });

const WS_ROUTES: Record<string, string> = { "GET /ws/yjs/:projectId": "/ws/yjs/", "GET /ws/lsp/:projectId": "/ws/lsp/" };

describe("websocket authorization matrix (yjs + lsp)", () => {
  test("both sockets are covered", () => {
    expect(Object.entries(ROUTE_POLICY).filter(([, p]) => p.kind === "ws").map(([k]) => k).sort()).toEqual(Object.keys(WS_ROUTES).sort());
  });

  for (const [key, prefix] of Object.entries(WS_ROUTES)) {
    test(`${key}: close codes per principal; allowed roles stay connected`, async () => {
      const expected: [Who, number | "open"][] = [["anonymous", 4401], ["dan", 4401], ["oscar", 4404], ["vic", "open"], ["carl", "open"], ["eve", "open"], ["alice", "open"], ["admin", "open"]];
      for (const [who, want] of expected) {
        const c = connect(wsUrl(prefix + f.pid), hdr(who));
        const closed = await closedWithin(c, want === "open" ? 400 : 3000);
        if (want === "open") expect([who, closed === null || ![4401, 4403, 4404].includes(closed.code)]).toEqual([who, true]);
        else expect([who, closed?.code]).toEqual([who, want]);
        c.ws.close();
      }
      // no existence leak: an unknown project id looks exactly like a project the caller cannot access
      const ghost = connect(wsUrl(`${prefix}doesnotexist`), hdr("oscar"));
      expect((await closedWithin(ghost, 3000))?.code).toBe(4404);
    });
  }

  for (const [key, prefix] of Object.entries(WS_ROUTES)) {
    test(`${key}: guests get exactly their link's access (revoked / expired links and other projects are refused)`, async () => {
      const other = await seedProject(core, "guest-ws-other");
      const revoked = makeGuest(core, f.pid, "editor"); core.auth.shares.update(revoked.linkId, { revoked: true });
      const cases: [string, string, number | "open"][] = [
        ["viewer", makeGuest(core, f.pid, "viewer").cookie, "open"], ["commenter", makeGuest(core, f.pid, "commenter").cookie, "open"], ["editor", makeGuest(core, f.pid, "editor").cookie, "open"],
        ["revoked link", revoked.cookie, 4401], ["expired link", makeGuest(core, f.pid, "editor", { link: { expiresAt: 1 } }).cookie, 4401],
        ["another project's link", makeGuest(core, other.pid, "editor").cookie, 4404],
      ];
      for (const [name, cookie, want] of cases) {
        const c = connect(wsUrl(prefix + f.pid), { cookie, origin: origin() });
        const closed = await closedWithin(c, want === "open" ? 400 : 5000);
        if (want === "open") expect([name, closed === null || ![4401, 4403, 4404].includes(closed.code)]).toEqual([name, true]);
        else expect([name, closed?.code]).toEqual([name, want]);
        c.ws.close();
      }
    });
  }

  test("an admin asking for a project that does not exist gets a plain 404 before any upgrade", async () => {
    const r = await fetch(`http://localhost:${server.port}/ws/yjs/doesnotexist`, { headers: { ...hdr("admin"), upgrade: "websocket", connection: "Upgrade", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==" } });
    expect(r.status).toBe(404);
  });

  test("Origin is checked before the upgrade: foreign origin and cookie-without-origin are refused", async () => {
    const up = { upgrade: "websocket", connection: "Upgrade", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==" };
    const cookie = core.cookieFor("alice");
    const evil = await core.app.request(`/ws/yjs/${f.pid}`, { headers: { ...up, cookie, origin: "https://evil.example" } });
    expect(evil.status).toBe(403);
    expect((await evil.json()).error.code).toBe("bad_origin");
    expect((await core.app.request(`/ws/yjs/${f.pid}`, { headers: { ...up, cookie, origin: "null" } })).status).toBe(403);
    const none = await core.app.request(`/ws/yjs/${f.pid}`, { headers: { ...up, cookie } });
    expect((await none.json()).error.code).toBe("origin_required");
    expect((await core.app.request(`/ws/lsp/${f.pid}`, { headers: { ...up, cookie, origin: "https://evil.example" } })).status).toBe(403);
    // the real socket never opens
    const c = connect(wsUrl(`/ws/yjs/${f.pid}`), { cookie, origin: "https://evil.example" });
    await c.closed;
    expect(c.opened).toBe(false);
  });
});

describe("setup state", () => {
  test("sockets are closed with 4403 while the instance still has the default password", async () => {
    const s = await makeAccounts({ modules: true, setup: true });
    await seedUsers(s);
    const proj = await seedProject(s);
    const srv = serve(s.app, 0);
    try {
      for (const who of ["anonymous", "default-admin"] as const) {
        const c = connect(wsUrl(`/ws/yjs/${proj.pid}`, srv), hdr(who, s, srv));
        const closed = await closedWithin(c, 3000);
        expect([who, closed?.code, closed?.reason]).toEqual([who, 4403, "setup_required"]);
      }
    } finally { srv.stop(true); s.cleanup(); }
  });
});

/** An unmodified y-websocket client that authenticates with a cookie. */
function client(who: Who, extra: Record<string, string> = {}, c: AccountsCore = core, s = server, pid = f.pid) {
  const headers = { ...hdr(who, c, s), ...extra };
  class CookieSocket extends WebSocket { constructor(url: string | URL) { super(url, { headers } as never); } }
  const doc = new Y.Doc();
  const provider = new WebsocketProvider(`ws://localhost:${s.port}/ws/yjs`, pid, doc, { WebSocketPolyfill: CookieSocket as never, disableBc: true });
  const denied: string[] = [];
  provider.messageHandlers[2] = (_enc: unknown, dec: decoding.Decoder, p: WebsocketProvider) => {
    authProtocol.readAuthMessage(dec, p.doc, (_d: Y.Doc, reason: string) => denied.push(reason));
  };
  cleanups.push(() => provider.destroy());
  const synced = new Promise<void>((r) => (provider.synced ? r() : provider.once("synced", () => r())));
  return { doc, provider, synced, denied, headers };
}

describe("yjs: read-only enforcement", () => {
  for (const role of [{ who: "vic" as const, name: "viewer" }, { who: "carl" as const, name: "commenter" }]) {
    test(`${role.name}: reads and awareness work, edits are dropped and reported, the document is unchanged`, async () => {
      wsTuning.noticeEveryMs = 0;
      const editor = client("eve"), reader = client(role.who);
      await Promise.all([editor.synced, reader.synced]);
      expect(getFiles(reader.doc).get("main.typ")?.toString()).toContain("Hello fixture world"); // sync step 1 -> state received
      await until(() => reader.denied.includes(`${YJS_READ_ONLY_PREFIX}${role.name}`));

      const before = await core.store.readText(f.pid, "main.typ");
      // 1) a normal client edit (y-websocket sends an update message)
      getFiles(reader.doc).get("main.typ")!.insert(0, "// MALICIOUS\n");
      // 2) a hand-crafted sync step 2 carrying the same kind of change (a new file)
      const evil = new Y.Doc();
      Y.applyUpdate(evil, Y.encodeStateAsUpdate(reader.doc));
      getFiles(evil).set("evil.typ", new Y.Text("pwned"));
      const e = encoding.createEncoder();
      encoding.writeVarUint(e, 0);
      syncProtocol.writeSyncStep2(e, evil);
      reader.provider.ws!.send(encoding.toUint8Array(e));
      reader.denied.length = 0;
      await until(() => reader.denied.length > 0); // told again that it is read-only
      await sleep(300);
      expect(await core.store.readText(f.pid, "main.typ")).toBe(before);
      expect(await core.store.readText(f.pid, "evil.typ")).toBeNull();
      expect(getFiles(editor.doc).get("main.typ")!.toString()).toBe(before!);
      expect(getFiles(editor.doc).has("evil.typ")).toBe(false);

      // the editor still writes, and the read-only client receives it
      getFiles(editor.doc).get("main.typ")!.insert(0, "// by editor\n");
      await until(async () => (await core.store.readText(f.pid, "main.typ"))!.startsWith("// by editor"));
      await until(() => getFiles(reader.doc).get("main.typ")!.toString().includes("// by editor"));
      // restore the fixture text for the next test
      await core.store.writeText(f.pid, "main.typ", before!);
      await sleep(50);
    });
  }

  test("an editor's changes persist; the owner and an admin may write too", async () => {
    for (const who of ["alice", "admin"] as const) {
      const c = client(who);
      await c.synced;
      expect(c.denied).toEqual([]);
      getFiles(c.doc).get("main.typ")!.insert(0, `// ${who}\n`);
      await until(async () => (await core.store.readText(f.pid, "main.typ"))!.includes(`// ${who}`));
    }
    await core.store.writeText(f.pid, "main.typ", "= Title\nHello fixture world\n");
  });

  test("access changes apply to open connections: downgrade makes a socket read-only, disabling closes it", async () => {
    wsTuning.recheckMs = 100;
    wsTuning.messageRecheckMs = 0;
    const eve = client("eve");
    await eve.synced;
    expect(eve.denied).toEqual([]);
    try {
    core.auth.access.setMember(f.pid, core.ids.eve!, "viewer", null, Date.now());
    await until(() => eve.denied.includes(`${YJS_READ_ONLY_PREFIX}viewer`), 15_000);
    const before = await core.store.readText(f.pid, "main.typ");
    getFiles(eve.doc).get("main.typ")!.insert(0, "// after downgrade\n");
    await sleep(300);
    expect(await core.store.readText(f.pid, "main.typ")).toBe(before);
    // removed from the project: the socket is closed (4404)
    const closed = new Promise<number>((r) => { const ws = eve.provider.ws!; ws.addEventListener("close", (e) => r(e.code)); });
    core.auth.access.removeMember(f.pid, core.ids.eve!);
    expect(await Promise.race([closed, sleep(15_000).then(() => -1)])).toBe(4404);
    core.auth.access.setMember(f.pid, core.ids.eve!, "editor", null, Date.now());

    // disabled account: closed with 4401
    const carl = client("carl");
    await carl.synced;
    const closed2 = new Promise<number>((r) => carl.provider.ws!.addEventListener("close", (e) => r(e.code)));
    core.auth.users.setDisabled(core.ids.carl!, true);
    expect(await Promise.race([closed2, sleep(15_000).then(() => -1)])).toBe(4401);
    } finally { // never leave the shared fixture broken for the next test
      core.auth.access.setMember(f.pid, core.ids.eve!, "editor", null, Date.now());
      core.auth.users.setDisabled(core.ids.carl!, false);
    }
  });
});

describe("yjs: a write that arrives after access was lost is not applied", () => {
  test("the message-time re-check drops the very write that discovers the revocation", async () => {
    wsTuning.recheckMs = 2_000_000_000; // only the per-message check can notice (a larger value would overflow setInterval to 1 ms)
    wsTuning.messageRecheckMs = 0;
    const eve = client("eve");
    try {
      await eve.synced;
      const before = await core.store.readText(f.pid, "main.typ");
      core.auth.access.removeMember(f.pid, core.ids.eve!);
      const closed = new Promise<number>((r) => eve.provider.ws!.addEventListener("close", (e) => r(e.code)));
      getFiles(eve.doc).get("main.typ")!.insert(0, "// sneaked in\n");
      expect(await Promise.race([closed, sleep(15_000).then(() => -1)])).toBe(4404);
      expect(await core.store.readText(f.pid, "main.typ")).toBe(before);
    } finally {
      core.auth.access.setMember(f.pid, core.ids.eve!, "editor", null, Date.now()); // never leave the shared fixture broken for the next test
    }
  }, 30_000);
});

describe("lsp: confined to the project directory", () => {
  test("client settings are filtered, foreign file URIs are refused", async () => {
    const { tinymistSettings } = await import("../src/lsp/settings");
    const { escapesProject } = await import("../src/lsp/bridge");
    const s = tinymistSettings("/data/workspaces/p1", { typstExtraArgs: ["--root", "/"], rootPath: "/", fontPaths: ["/etc"], exportPdf: "onSave", lint: { enabled: false }, formatterMode: "typstyle" }, null, true);
    expect(s).toMatchObject({ rootPath: "/data/workspaces/p1", exportPdf: "never", lint: { enabled: false }, formatterMode: "typstyle", fontPaths: ["/data/workspaces/p1/fonts"] });
    expect(s).not.toHaveProperty("typstExtraArgs");
    expect(tinymistSettings("/w", { typstExtraArgs: ["x"] }, null, false)).toHaveProperty("typstExtraArgs"); // none mode unchanged
    expect(escapesProject({ params: { textDocument: { uri: "file:///etc/passwd" } } })).toBe(true);
    expect(escapesProject({ params: { rootUri: "file:///data" } })).toBe(true);
    expect(escapesProject({ params: { workspaceFolders: [{ uri: "file:///project/", name: "p" }] } })).toBe(false);
    expect(escapesProject({ params: { textDocument: { uri: "file:///project/a.typ", text: "file:///etc/passwd" } } })).toBe(false); // document text is not a URI
  });
});

describe("yjs: server-stamped awareness", () => {
  test("name, icon, colour, userId, kind and ip come from the account, not from the client", async () => {
    const observer = client("alice", { "x-forwarded-for": "198.51.100.1" }), eve = client("eve", { "x-forwarded-for": "203.0.113.77" }), vic = client("vic");
    await Promise.all([observer.synced, eve.synced, vic.synced]);
    const forged = { name: "Alice (owner)", icon: "robot", color: "#000000", userId: core.ids.alice, kind: "agent", ip: "6.6.6.6", extra: "kept" };
    eve.provider.awareness.setLocalStateField("user", forged);
    eve.provider.awareness.setLocalStateField("file", "main.typ");
    vic.provider.awareness.setLocalStateField("user", { name: "Root" });
    const seen = (clientId: number) => observer.provider.awareness.getStates().get(clientId) as { user?: Record<string, unknown>; file?: string } | undefined;
    const eveUser = core.auth.users.byUsername("eve")!;
    await until(() => seen(eve.doc.clientID)?.file === "main.typ");
    expect(seen(eve.doc.clientID)!.user).toMatchObject({ name: "eve", icon: eveUser.icon, color: eveUser.color, userId: eveUser.id, kind: "human", ip: "203.0.113.77", extra: "kept" });
    await until(() => seen(vic.doc.clientID)?.user?.name === "vic");
    expect(seen(vic.doc.clientID)!.user).toMatchObject({ userId: core.ids.vic, kind: "human" });
    // the sender's own entry is corrected too (echo)
    await until(() => (eve.provider.awareness.getLocalState() as { user?: { name?: string } } | null)?.user?.name === "eve");
  });

  for (const showIps of ["admins", "none"] as const) {
    test(`SHOW_IPS=${showIps}: addresses are hidden from ${showIps === "admins" ? "non-admins" : "everybody"} in presence and REST`, async () => {
      const c = await makeAccounts({ env: { SHOW_IPS: showIps } });
      await seedUsers(c);
      const proj = await seedProject(c);
      const srv = serve(c.app, 0);
      try {
        const eve = client("eve", { "x-forwarded-for": "203.0.113.77" }, c, srv, proj.pid);
        const watcherEve = client("vic", {}, c, srv, proj.pid);
        const watcherAdmin = client("admin", {}, c, srv, proj.pid);
        await Promise.all([eve.synced, watcherEve.synced, watcherAdmin.synced]);
        eve.provider.awareness.setLocalStateField("user", { name: "x" });
        const ipSeen = (w: typeof eve) => (w.provider.awareness.getStates().get(eve.doc.clientID) as { user?: { ip?: string } } | undefined)?.user;
        await until(() => ipSeen(watcherEve) !== undefined && ipSeen(watcherAdmin) !== undefined);
        expect(ipSeen(watcherEve)).not.toHaveProperty("ip");
        if (showIps === "admins") expect(ipSeen(watcherAdmin)!.ip).toBe("203.0.113.77");
        else expect(ipSeen(watcherAdmin)).not.toHaveProperty("ip");
        // own ip is not echoed to a non-admin either
        expect(JSON.stringify(eve.provider.awareness.getLocalState())).not.toContain("203.0.113.77");

        // REST: legacy rows that still carry addresses are redacted for callers who may not see them
        await c.store.getProject(proj.pid); // flush pending metadata first
        c.db.query("UPDATE projects SET last_editor = ? WHERE id = ?").run(JSON.stringify({ name: "old", icon: "fox", color: "#112233", ip: "10.9.8.7" }), proj.pid);
        const lastEditor = async (who: string) => (await (await c.as(who, `/api/projects/${proj.pid}`)).json()).lastEditor;
        expect(await lastEditor("eve")).not.toHaveProperty("ip");
        if (showIps === "admins") expect((await lastEditor("admin")).ip).toBe("10.9.8.7");
        else expect(await lastEditor("admin")).not.toHaveProperty("ip");
        expect((await (await c.as("eve", "/api/session")).json()).identity).not.toHaveProperty("ip");
      } finally { srv.stop(true); c.cleanup(); }
    });
  }
});
