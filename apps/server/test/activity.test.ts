import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import { acceptSuggestion, createThread, getFiles, getThreads, setThreadResolved, type ActivityEvent, type ClientIdentity } from "@typst-collab/shared";
import { serve } from "../src/core/app";
import { EDIT_BURST_GAP_MS } from "../src/core/activity";
import { observeActivity } from "../src/core/activity-observer";
import { mountActivity } from "../src/core/activity-routes";
import { makeCore, sleep, until, type TestCore } from "./helpers";

let core: TestCore;
let id: string;
const alice: ClientIdentity = { name: "Alice", icon: "fox", color: "#112233", kind: "human" };
const bob: ClientIdentity = { name: "Bob", icon: "owl", color: "#332211", kind: "human" };
const store = () => core.store;
const feed = async (limit = 50) => store().listActivity(id, { limit });

beforeEach(async () => {
  core = await makeCore();
  id = (await store().createProject({ name: "A", templateId: "blank", creator: alice })).id;
});
afterEach(() => core.cleanup());

describe("activity recording", () => {
  test("project creation, file create / rename / delete / upload, versions and restore", async () => {
    await store().writeText(id, "ch/intro.typ", "= Intro", alice);
    await store().move(id, "ch/intro.typ", "ch/one.typ", bob);
    await store().move(id, "ch", "chapters", bob);
    await store().putAsset(id, "img/a.png", new Uint8Array([1, 2, 3]), "image/png", alice);
    await store().remove(id, "img/a.png", alice);
    const v = await store().createVersion(id, { label: "draft", kind: "manual", author: alice });
    await store().restoreVersion(id, v.id, bob);
    const events = (await feed()).reverse();
    const brief = events.map((e) => `${e.kind}|${e.actor?.name ?? "-"}|${e.path ?? ""}|${e.detail ?? ""}`);
    expect(brief).toEqual([
      "create|Alice||created the project",
      "create|Alice|ch/intro.typ|",
      "rename|Bob|ch/one.typ|renamed ch/intro.typ → ch/one.typ",
      "rename|Bob|chapters|renamed folder ch → chapters",
      "upload|Alice|img/a.png|uploaded img/a.png (3 B)",
      "delete|Alice|img/a.png|",
      "version|Alice||saved version “draft”",
      "restore|Bob||restored version “draft”",
    ]);
    expect(events.find((e) => e.kind === "version")!.versionId).toBe(v.id);
    expect(events.find((e) => e.kind === "restore")!.versionId).toBe(v.id);
    // auto / pre-restore snapshots are not separate events
    expect(events.filter((e) => e.kind === "version")).toHaveLength(1);
  });

  test("edits are aggregated per actor + file with a running +N −M detail, updated in place", async () => {
    await store().writeText(id, "main.typ", "hello", alice);
    await store().editText(id, "main.typ", [{ oldText: "hello", newText: "hello world" }], alice);
    await store().editText(id, "main.typ", [{ oldText: "world", newText: "there" }], alice);
    await store().writeText(id, "main.typ", "hello there!", bob);
    await store().writeText(id, "notes.typ", "x", alice); // create, not an edit
    await store().editText(id, "notes.typ", [{ oldText: "x", newText: "xy" }], alice);
    const edits = (await feed()).filter((e) => e.kind === "edit");
    const byKey = Object.fromEntries(edits.map((e) => [`${e.actor?.name}:${e.path}`, e.detail]));
    expect(edits).toHaveLength(3);
    // blank template text replaced by "hello" (+5 -N), then +6, then +5 -5 => all in ONE row
    expect(byKey["Alice:main.typ"]).toMatch(/^\+16 −\d+ chars$/);
    expect(byKey["Bob:main.typ"]).toBe("+1 −0 chars");
    expect(byKey["Alice:notes.typ"]).toBe("+1 −0 chars");
  });

  test("a burst ends after 5 minutes of quiet", () => {
    const log = store().activity;
    const t0 = Date.now();
    log.noteEdit(id, alice, "main.typ", 10, 0, t0);
    log.noteEdit(id, alice, "main.typ", 5, 1, t0 + 60_000);
    log.noteEdit(id, alice, "main.typ", 1, 0, t0 + 60_000 + EDIT_BURST_GAP_MS + 1);
    const edits = log.list(id, { before: Number.MAX_SAFE_INTEGER }).filter((e) => e.kind === "edit");
    expect(edits.map((e) => e.detail)).toEqual(["+1 −0 chars", "+15 −1 chars"]);
    expect(edits[1]!.at).toBe(t0 + 60_000); // updated in place: `at` moves to the latest edit
  });

  test("bursts resume from SQL after the in-memory state is gone (eviction / restart)", async () => {
    const t0 = Date.now();
    store().activity.noteEdit(id, alice, "x.typ", 3, 0, t0);
    store().activity.flush();
    (store().activity as unknown as { bursts: Map<string, unknown> }).bursts.clear();
    store().activity.noteEdit(id, alice, "x.typ", 2, 0, t0 + 1000);
    const edits = (await feed()).filter((e) => e.kind === "edit");
    expect(edits).toHaveLength(1);
    expect(edits[0]!.detail).toBe("+5 −0 chars");
  });

  test("pagination with limit / before, and pruning", async () => {
    const log = store().activity;
    const t0 = Date.now() - 1000;
    for (let i = 0; i < 30; i++) log.record({ projectId: id, kind: "version", detail: `v${i}`, at: t0 + i });
    const page1 = await store().listActivity(id, { limit: 10 });
    expect(page1).toHaveLength(10);
    const page2 = await store().listActivity(id, { limit: 10, before: page1.at(-1)!.at });
    expect(page2[0]!.at).toBeLessThan(page1.at(-1)!.at);
    log.prune(id, Date.now(), 12);
    expect((await store().listActivity(id, { limit: 500 })).length).toBe(12);
    log.record({ projectId: id, kind: "version", detail: "ancient", at: Date.now() - 91 * 24 * 3_600_000 });
    log.prune();
    expect((await store().listActivity(id, { limit: 500 })).some((e) => e.detail === "ancient")).toBe(false);
  });

  test("ZIP import records one import event instead of one per file", async () => {
    const { zipSync, strToU8 } = await import("fflate");
    const zip = zipSync({ "main.typ": strToU8("= Hi"), "a.typ": strToU8("a"), "b.typ": strToU8("b") });
    const r = await core.app.request("/api/projects/import?name=Imp", { method: "POST", headers: { "content-type": "application/zip", "x-collab-name": "Alice" }, body: zip });
    expect(r.status).toBe(201);
    const pid = ((await r.json()) as { id: string }).id;
    const kinds = (await store().listActivity(pid)).map((e) => e.kind).reverse();
    expect(kinds).toEqual(["create", "import"]);
  });

  test("REST endpoint", async () => {
    await store().writeText(id, "a.typ", "a", alice);
    const r = await core.app.request(`/api/projects/${id}/activity?limit=1`);
    expect(r.status).toBe(200);
    const body = (await r.json()) as ActivityEvent[];
    expect(body).toHaveLength(1);
    expect(body[0]).toMatchObject({ kind: "create", path: "a.typ", actor: { name: "Alice" }, projectId: id });
    expect((await core.app.request(`/api/projects/${id}/activity?limit=abc`)).status).toBe(400);
    expect((await core.app.request(`/api/projects/nope000000/activity`)).status).toBe(404);
  });

  test("deleting a project removes its activity", async () => {
    await store().writeText(id, "a.typ", "a", alice);
    await store().deleteProject(id);
    const n = core.db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM activity WHERE project_id = ?").get(id)!.n;
    expect(n).toBe(0);
  });
});

describe("websocket peers and comment threads", () => {
  let server: ReturnType<typeof serve>;
  const providers: WebsocketProvider[] = [];
  beforeEach(() => { server = serve(core.app, 0); });
  afterEach(() => { for (const p of providers.splice(0)) p.destroy(); server.stop(true); });

  async function client(user: ClientIdentity | null) {
    const doc = new Y.Doc();
    const provider = new WebsocketProvider(`ws://localhost:${server.port}/ws/yjs`, id, doc, { WebSocketPolyfill: WebSocket as never, disableBc: true });
    providers.push(provider);
    if (user) provider.awareness.setLocalStateField("user", user);
    await new Promise<void>((r) => (provider.synced ? r() : provider.once("synced", () => r())));
    if (user) await until(() => [...core.store.docs.peek(id)!.awareness.getStates().values()].some((s) => (s as { user?: { name: string } }).user?.name === user.name));
    return doc;
  }

  test("client edits are attributed to the connection's awareness user (or null)", async () => {
    const doc = await client(bob);
    const t = getFiles(doc).get("main.typ")!;
    t.insert(0, "abc");
    t.delete(0, 1);
    getFiles(doc).set("new.typ", new Y.Text("n"));
    await until(async () => (await feed()).some((e) => e.kind === "create" && e.path === "new.typ"));
    const anon = await client(null);
    getFiles(anon).get("main.typ")!.insert(0, "zz");
    await until(async () => (await feed()).some((e) => e.kind === "edit" && e.actor === null));
    const events = await feed();
    expect(events.find((e) => e.kind === "edit" && e.actor?.name === "Bob")!.detail).toBe("+3 −1 chars");
    expect(events.find((e) => e.kind === "create" && e.path === "new.typ")!.actor?.name).toBe("Bob");
    expect(events.find((e) => e.kind === "edit" && e.actor === null)!.detail).toBe("+2 −0 chars");
  });

  test("client rename is detected as one rename event", async () => {
    const doc = await client(bob);
    doc.transact(() => {
      const files = getFiles(doc);
      const text = files.get("main.typ")!.toString();
      files.delete("main.typ");
      files.set("renamed.typ", new Y.Text(text));
    });
    await until(async () => (await feed()).some((e) => e.kind === "rename"));
    expect((await feed()).find((e) => e.kind === "rename")).toMatchObject({ actor: { name: "Bob" }, path: "renamed.typ", detail: "renamed main.typ → renamed.typ" });
  });

  test("thread created / replied / resolved / suggestion accepted are recorded", async () => {
    const doc = await client(bob);
    const len = getFiles(doc).get("main.typ")!.length;
    const tid = createThread(doc, { kind: "comment", file: "main.typ", from: 0, to: Math.min(5, len), author: bob, text: "Is this right?" });
    await until(async () => (await feed()).some((e) => e.kind === "comment"));
    await store().replyThread(id, tid, "Yes it is", alice);
    setThreadResolved(doc, tid, true, bob);
    const sid = createThread(doc, { kind: "suggestion", file: "main.typ", from: 0, to: 1, author: bob, replacement: "X" });
    await until(async () => (await store().listThreads(id)).some((t) => t.id === sid));
    acceptSuggestion(doc, sid);
    await until(async () => (await feed()).filter((e) => e.kind === "comment").length >= 5);
    const details = (await feed()).filter((e) => e.kind === "comment").reverse().map((e) => `${e.actor?.name}:${e.detail}`);
    expect(details).toEqual([
      "Bob:commented: “Is this right?”",
      "Alice:replied: “Yes it is”",
      "Bob:resolved a comment",
      "Bob:suggested a change",
      "Bob:accepted a suggestion",
    ]);
    expect((await feed()).find((e) => e.kind === "comment")!.path).toBe("main.typ");
    expect(getThreads(doc).size).toBe(2);
  });
});

describe("SSE stream", () => {
  async function readUntil(reader: ReadableStreamDefaultReader<Uint8Array>, pred: (s: string) => boolean, ms = 3000) {
    const dec = new TextDecoder();
    let buf = "";
    const deadline = Date.now() + ms;
    while (!pred(buf)) {
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`timeout; got: ${buf.slice(-500)}`);
      const r = await Promise.race([reader.read(), sleep(left).then(() => null)]);
      if (!r || r.done) break;
      buf += dec.decode(r.value, { stream: true });
    }
    return buf;
  }

  test("streams new and updated events with proxy-friendly headers", async () => {
    const server = serve(core.app, 0);
    try {
      const ctrl = new AbortController();
      const res = await fetch(`http://localhost:${server.port}/api/projects/${id}/activity/stream`, { signal: ctrl.signal });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toStartWith("text/event-stream");
      expect(res.headers.get("cache-control")).toBe("no-cache, no-transform");
      expect(res.headers.get("x-accel-buffering")).toBe("no");
      const reader = res.body!.getReader();
      await readUntil(reader, (s) => s.includes("event: ready"));
      await store().writeText(id, "s.typ", "s", alice);
      const got = await readUntil(reader, (s) => s.includes('"path":"s.typ"'));
      const data = got.split("\n").find((l) => l.startsWith("data: {") && l.includes("s.typ"))!;
      expect(JSON.parse(data.slice(6))).toMatchObject({ kind: "create", path: "s.typ", actor: { name: "Alice" } });
      // aggregated edit: first insert, then the in-place update re-sent with the same id
      await store().editText(id, "s.typ", [{ oldText: "s", newText: "st" }], alice);
      await store().editText(id, "s.typ", [{ oldText: "st", newText: "stu" }], alice);
      store().activity.flush();
      const more = await readUntil(reader, (s) => s.includes("+2 −0 chars"));
      const ids = [...more.matchAll(/^id: (\S+)\nevent: activity\ndata: (.*)$/gm)].filter((m) => m[2]!.includes('"edit"')).map((m) => m[1]);
      expect(ids.length).toBeGreaterThanOrEqual(2);
      expect(new Set(ids).size).toBe(1);
      ctrl.abort();
      await sleep(30);
      expect((store().activity as unknown as { listeners: Map<string, Set<unknown>> }).listeners.get(id)?.size ?? 0).toBe(0);
      expect((await fetch(`http://localhost:${server.port}/api/projects/nope000000/activity/stream`)).status).toBe(404);
    } finally {
      server.stop(true);
    }
  });

  test("sends heartbeats", async () => {
    const app = new Hono();
    mountActivity(app, store(), { heartbeatMs: 40 });
    const server = Bun.serve({ port: 0, fetch: app.fetch });
    try {
      const ctrl = new AbortController();
      const res = await fetch(`http://localhost:${server.port}/api/projects/${id}/activity/stream`, { signal: ctrl.signal });
      const got = await readUntil(res.body!.getReader(), (s) => (s.match(/^: hb /gm)?.length ?? 0) >= 2);
      expect(got).toContain("retry: 3000");
      ctrl.abort();
    } finally {
      server.stop(true);
    }
  });
});

describe("edit counting from the transaction", () => {
  type Note = { path: string; added: number; removed: number };
  const harness = () => {
    const doc = new Y.Doc();
    const notes: Note[] = [];
    const activity = { noteEdit: (_p: string, _a: unknown, path: string, added: number, removed: number) => notes.push({ path, added, removed }), record: () => {} };
    observeActivity({ id: "p", doc } as never, { actorOf: () => null } as never, activity as never, () => false);
    const files = getFiles(doc);
    files.set("a.typ", new Y.Text("hello world"));
    files.set("b.typ", new Y.Text(""));
    notes.length = 0;
    return { doc, notes, files, a: files.get("a.typ")!, b: files.get("b.typ")! };
  };

  test("insert, delete and replace are counted exactly; remote updates too", () => {
    const { doc, notes, a } = harness();
    a.insert(5, ", big"); a.delete(0, 3); a.doc!.transact(() => { a.delete(0, 2); a.insert(0, "xyz"); });
    expect(notes).toEqual([{ path: "a.typ", added: 5, removed: 0 }, { path: "a.typ", added: 0, removed: 3 }, { path: "a.typ", added: 3, removed: 2 }]);
    notes.length = 0;
    const remote = new Y.Doc(); Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc));
    const before = Y.encodeStateVector(doc);
    getFiles(remote).get("a.typ")!.insert(0, "R"); getFiles(remote).get("a.typ")!.delete(1, 2);
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(remote, before), "remote-peer");
    expect(notes).toEqual([{ path: "a.typ", added: 1, removed: 2 }]);
  });

  test("a transaction that also touches another file or a thread falls back to the exact delta (nothing else is counted)", () => {
    const { doc, notes, a, b } = harness();
    doc.transact(() => { a.insert(0, "12"); b.insert(0, "123456"); getThreads(doc).set("t1", new Y.Map()); });
    expect(notes.sort((x, y) => x.path.localeCompare(y.path))).toEqual([{ path: "a.typ", added: 2, removed: 0 }, { path: "b.typ", added: 6, removed: 0 }]);
    notes.length = 0;
    doc.transact(() => { a.insert(0, "q"); getThreads(doc).set("t2", new Y.Map()); }); // one text event, but another type changed too
    expect(notes).toEqual([{ path: "a.typ", added: 1, removed: 0 }]);
  });

  test("per-update cost stays flat on a long-lived document (was 0.1 ms -> 1.75 ms after 40k edits)", () => {
    const { a } = harness();
    const time = (n: number) => { const t0 = performance.now(); for (let i = 0; i < n; i++) a.insert(a.length, "x"); return (performance.now() - t0) / n; };
    const early = time(500);
    for (let i = 0; i < 15_000; i++) a.insert(Math.floor(a.length / 2), "y"); // scattered edits: many items
    const late = time(500);
    expect(late).toBeLessThan(Math.max(0.5, early * 8)); // the delta walk was ~17x slower at this size; this is flat
  });
});
