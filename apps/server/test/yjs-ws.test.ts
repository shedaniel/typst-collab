import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import { getFiles, getMainFile } from "@typst-collab/shared";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { serve } from "../src/core/app";
import { stampIp } from "../src/core/yjs-ws";
import { makeCore, sleep, until, type TestCore } from "./helpers";

let core: TestCore;
let server: ReturnType<typeof serve>;
let projectId: string;
const providers: WebsocketProvider[] = [];

const url = () => `ws://localhost:${server.port}/ws/yjs`;
function client(room = projectId, name?: string) {
  const doc = new Y.Doc();
  const provider = new WebsocketProvider(url(), room, doc, { WebSocketPolyfill: WebSocket as never, disableBc: true });
  providers.push(provider);
  if (name) provider.awareness.setLocalStateField("user", { name, icon: "fox", color: "#123456" });
  return { doc, provider, synced: new Promise<void>((r) => (provider.synced ? r() : provider.once("synced", () => r()))) };
}

beforeEach(async () => {
  core = await makeCore();
  server = serve(core.app, 0);
  projectId = (await core.store.createProject({ name: "collab", templateId: "blank" })).id;
});
afterEach(() => {
  for (const p of providers.splice(0)) p.destroy();
  server.stop(true);
  core.cleanup();
});

describe("y-websocket interop", () => {
  test("two real y-websocket clients sync edits both ways", async () => {
    const a = client(), b = client();
    await Promise.all([a.synced, b.synced]);
    expect(getMainFile(a.doc)).toBe("main.typ");
    const ta = getFiles(a.doc).get("main.typ")!;
    expect(ta.toString()).toContain("Untitled document");

    ta.insert(0, "// from A\n");
    await until(() => getFiles(b.doc).get("main.typ")?.toString().startsWith("// from A\n") === true);

    getFiles(b.doc).set("notes.typ", new Y.Text("hello from B"));
    await until(() => getFiles(a.doc).get("notes.typ")?.toString() === "hello from B");

    // the server-side view is the same live doc
    await until(async () => (await core.store.readText(projectId, "notes.typ")) === "hello from B");
    expect((await core.store.readText(projectId, "main.typ"))!.startsWith("// from A\n")).toBe(true);
    await until(async () => (await core.store.getProject(projectId))!.fileCount === 2);
  });

  test("server-side writes reach connected clients; client edits reach store subscribers", async () => {
    const a = client();
    await a.synced;
    await core.store.writeText(projectId, "main.typ", "written by REST");
    await until(() => getFiles(a.doc).get("main.typ")?.toString() === "written by REST");

    const events: string[] = [];
    const off = await core.store.subscribe(projectId, (e) => { if (e.kind === "text") events.push(`${e.path}:${e.origin}`); });
    getFiles(a.doc).get("main.typ")!.insert(0, "x");
    await until(() => events.includes("main.typ:client"));
    off();
  });

  test("awareness: client presence, ip-bearing identity, agent announcements, cleanup on disconnect", async () => {
    const a = client(projectId, "Alice"), b = client(projectId, "Bob");
    await Promise.all([a.synced, b.synced]);
    const names = (c: typeof a) => [...c.provider.awareness.getStates().values()].map((s) => (s as { user?: { name: string } }).user?.name).filter(Boolean).sort();
    await until(() => names(a).join() === "Alice,Bob" && names(b).join() === "Alice,Bob");
    expect(core.store.docs.connectedNames().sort()).toEqual(["Alice", "Bob"]);

    core.store.announcePresence(projectId, { name: "Claude (agent)", icon: "robot", color: "#d97706", kind: "agent" }, { file: "main.typ", ttlMs: 1200 });
    await until(() => names(a).includes("Claude (agent)"));
    const agent = [...a.provider.awareness.getStates().values()].find((s) => (s as { user?: { kind?: string } }).user?.kind === "agent") as { file: string };
    expect(agent.file).toBe("main.typ");
    await until(() => !names(a).includes("Claude (agent)"), 4000); // ttl expiry

    b.provider.destroy();
    await until(() => names(a).join() === "Alice");
  });

  test("server stamps the real connection IP into awareness; spoofed values never reach peers", async () => {
    const ipOf = (c: ReturnType<typeof client>, name: string) =>
      ([...c.provider.awareness.getStates().values()].find((s) => (s as { user?: { name: string } }).user?.name === name) as { user: { ip?: string; color: string } } | undefined)?.user;
    const mk = (extra?: Record<string, string>) => {
      const doc = new Y.Doc();
      const provider = new WebsocketProvider(url(), projectId, doc, { WebSocketPolyfill: class extends WebSocket { constructor(u: string | URL, p?: string | string[]) { super(u, { headers: extra } as never); void p; } } as never, disableBc: true });
      providers.push(provider);
      return { doc, provider, synced: new Promise<void>((r) => provider.once("synced", () => r())) };
    };
    const liar = mk({ "x-forwarded-for": "::ffff:10.1.2.3, 192.168.0.1" }), watcher = mk({ "x-real-ip": "10.9.9.9" });
    await Promise.all([liar.synced, watcher.synced]);
    liar.provider.awareness.setLocalStateField("user", { name: "Liar", icon: "fox", color: "#112233", ip: "6.6.6.6" });
    watcher.provider.awareness.setLocalStateField("user", { name: "Watcher", icon: "owl", color: "#445566" });

    await until(() => ipOf(watcher, "Liar") !== undefined && ipOf(liar, "Watcher") !== undefined);
    expect(ipOf(watcher, "Liar")).toMatchObject({ ip: "10.1.2.3", color: "#112233" }); // corrected + rest untouched
    expect(ipOf(liar, "Watcher")?.ip).toBe("10.9.9.9");                                // missing ip filled in
    await until(() => ipOf(liar, "Liar")?.ip === "10.1.2.3");                          // sender sees its corrected entry
    // later updates (cursor moves) stay corrected and are not clobbered by the echo
    liar.provider.awareness.setLocalStateField("file", "main.typ");
    liar.provider.awareness.setLocalStateField("user", { name: "Liar", icon: "fox", color: "#112233", ip: "7.7.7.7" });
    await until(() => (watcher.provider.awareness.getStates().get(liar.provider.awareness.clientID) as { file?: string } | undefined)?.file === "main.typ");
    expect(ipOf(watcher, "Liar")?.ip).toBe("10.1.2.3");
    expect(core.store.docs.connectedNames().sort()).toEqual(["Liar", "Watcher"]);
  });

  test("late joiner receives full state and existing awareness", async () => {
    const a = client(projectId, "Alice");
    await a.synced;
    getFiles(a.doc).set("late.typ", new Y.Text("L"));
    await until(async () => (await core.store.readText(projectId, "late.typ")) === "L"); // the server has it (no fixed sleep: CPU-starved machines)
    const c = client();
    await c.synced;
    expect(getFiles(c.doc).get("late.typ")?.toString()).toBe("L");
    await until(() => [...c.provider.awareness.getStates().values()].some((s) => (s as { user?: { name: string } }).user?.name === "Alice"));
  });

  test("content persists across a server restart", async () => {
    const a = client();
    await a.synced;
    getFiles(a.doc).get("main.typ")!.insert(0, "persist me\n");
    getFiles(a.doc).set("extra.typ", new Y.Text("extra"));
    await until(async () => (await core.store.readText(projectId, "extra.typ")) === "extra" && ((await core.store.readText(projectId, "main.typ")) ?? "").startsWith("persist me"));
    a.provider.destroy();
    await until(() => !core.store.docs.peek(projectId)); // doc idles out: compaction + eviction

    const dir = core.dir;
    const blobs = core.blobs;
    server.stop(true);
    core.store.close();

    const core2 = await makeCore({ dir, blobs });
    const server2 = serve(core2.app, 0);
    try {
      expect((await core2.store.readText(projectId, "main.typ"))!.startsWith("persist me\n")).toBe(true);
      const doc = new Y.Doc();
      const p = new WebsocketProvider(`ws://localhost:${server2.port}/ws/yjs`, projectId, doc, { WebSocketPolyfill: WebSocket as never, disableBc: true });
      providers.push(p);
      await new Promise<void>((r) => (p.synced ? r() : p.once("synced", () => r())));
      expect(getFiles(doc).get("extra.typ")?.toString()).toBe("extra");
      expect((await core2.store.listProjects())[0]!.fileCount).toBe(2);
    } finally {
      providers.splice(0).forEach((x) => x.destroy());
      server2.stop(true);
      core2.cleanup();
    }
  });

  test("unknown project is rejected before upgrade; deleting a project disconnects its peers", async () => {
    const res = await fetch(`http://localhost:${server.port}/ws/yjs/doesnotexist`, { headers: { upgrade: "websocket", connection: "Upgrade", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", "sec-websocket-version": "13" } });
    expect(res.status).toBe(404);

    const a = client();
    await a.synced;
    expect(a.provider.wsconnected).toBe(true);
    await core.store.deleteProject(projectId);
    await until(() => !a.provider.wsconnected);
  });
});

describe("stampIp", () => {
  const enc = (entries: [number, number, unknown][]) => {
    const e = encoding.createEncoder();
    encoding.writeVarUint(e, entries.length);
    for (const [id, clock, st] of entries) { encoding.writeVarUint(e, id); encoding.writeVarUint(e, clock); encoding.writeVarString(e, JSON.stringify(st)); }
    return encoding.toUint8Array(e);
  };
  const dec = (u: Uint8Array) => {
    const d = decoding.createDecoder(u);
    return Array.from({ length: decoding.readVarUint(d) }, () => [decoding.readVarUint(d), decoding.readVarUint(d), JSON.parse(decoding.readVarString(d))] as [number, number, unknown]);
  };

  test("overrides user.ip, passes removals and non-user states through, drops foreign client ids", () => {
    const r = stampIp(enc([[1, 5, { user: { name: "a", ip: "9.9.9.9" }, file: "x" }], [2, 3, null], [3, 1, { cursor: 1 }], [4, 2, { user: { name: "b" } }]]), "10.0.0.1", (id) => id !== 4);
    expect(dec(r.stamped)).toEqual([[1, 5, { user: { name: "a", ip: "10.0.0.1" }, file: "x" }], [2, 3, null], [3, 1, { cursor: 1 }]]);
    expect(dec(r.echo!)).toEqual([[1, 6, { user: { name: "a", ip: "10.0.0.1" }, file: "x" }]]); // clock + 1 so the sender accepts it
  });

  test("no echo when already correct; unknown ip removes a spoofed value", () => {
    expect(stampIp(enc([[1, 1, { user: { name: "a", ip: "10.0.0.1" } }]]), "10.0.0.1").echo).toBeNull();
    expect(dec(stampIp(enc([[1, 1, { user: { name: "a", ip: "6.6.6.6" } }]]), undefined).stamped)).toEqual([[1, 1, { user: { name: "a" } }]]);
  });
});
