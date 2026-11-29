import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import { getAuthors, getFiles, YKEY_COLLAB, type ClientIdentity } from "@typst-collab/shared";
import { serve } from "../src/core/app";
import { EditError } from "../src/core/errors";
import { makeCore, sleep, until, type TestCore } from "./helpers";

const human: ClientIdentity = { name: "Brian", icon: "fox", color: "#112233", kind: "human" };
const a: ClientIdentity = { name: "claude-code (agent)", icon: "robot", color: "#2563eb", kind: "agent" };
const b: ClientIdentity = { name: "cursor (agent)", icon: "robot", color: "#dc2626", kind: "agent" };

/** Same attribution the web app computes (authorship/attribution.ts): every live char -> inserting client. */
function runs(t: Y.Text): { text: string; client: number }[] {
  const delta = t.toDelta(Y.snapshot(t.doc!), Y.emptySnapshot, (type: "added" | "removed", id: Y.ID) => ({ type, user: id.client })) as {
    insert: string; attributes?: { ychange?: { user: number } };
  }[];
  const out: { text: string; client: number }[] = [];
  for (const op of delta) {
    const client = op.attributes?.ychange?.user ?? -1;
    const last = out.at(-1);
    if (last?.client === client) last.text += op.insert; else out.push({ text: op.insert, client });
  }
  return out;
}
/** Names like the web resolver: authors map first, then PermanentUserData. */
function named(doc: Y.Doc, t: Y.Text) {
  const pud = new Y.PermanentUserData(doc, doc.getMap(YKEY_COLLAB.users));
  const authors = getAuthors(doc);
  return runs(t).map((r) => ({ text: r.text, who: authors.get(String(r.client))?.name ?? pud.getUserByClientId(r.client) ?? "Server / agent" }));
}

let core: TestCore | undefined;
const dirs: string[] = [];
const providers: WebsocketProvider[] = [];
afterEach(() => {
  for (const p of providers.splice(0)) p.destroy();
  core?.cleanup();
  core = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const DOC = "AAAA\nBBBB\nCCCC\n";
async function setup(dir?: string) {
  core = await makeCore(dir ? { dir } : {});
  return core;
}

describe("per-agent virtual client ids", () => {
  test("two agents + a human REST write + template: items map to distinct ids that resolve to names; server id restored", async () => {
    const c = await setup();
    const id = (await c.store.createProject({ name: "P", templateId: "blank", creator: a })).id; // template text stays "Server"
    await c.store.writeText(id, "main.typ", DOC, human);
    await c.store.editText(id, "main.typ", [{ oldText: "AAAA", newText: "AAAA by A" }], a);
    await c.store.editText(id, "main.typ", [{ oldText: "CCCC", newText: "CCCC by B" }], b);
    await c.store.writeText(id, "tpl.typ", "x", human);
    const l = c.store.docs.peek(id)!;
    expect(l.doc.clientID).toBe(l.serverClientId);
    await expect(c.store.editText(id, "main.typ", [{ oldText: "nope", newText: "x" }], a)).rejects.toBeInstanceOf(EditError);
    expect(l.doc.clientID).toBe(l.serverClientId);

    const t = getFiles(l.doc).get("main.typ")!;
    const r = runs(t);
    const ids = new Set(r.map((x) => x.client));
    const ida = r.find((x) => x.text.includes(" by A"))!.client, idb = r.find((x) => x.text.includes(" by B"))!.client;
    expect(ida).not.toBe(idb);
    expect(ida).not.toBe(l.serverClientId);
    expect(r.find((x) => x.text.includes("BBBB"))!.client).toBe(l.serverClientId); // human REST write -> server
    expect(ids.size).toBe(3);
    expect(named(l.doc, t)).toEqual([
      { text: "AAAA", who: "Server / agent" }, { text: " by A", who: a.name }, { text: "\nBBBB\nCCCC", who: "Server / agent" },
      { text: " by B", who: b.name }, { text: "\n", who: "Server / agent" },
    ]);
    expect(getAuthors(l.doc).get(String(ida))).toEqual({ id: "agent:claude-code", name: a.name, icon: "robot", color: a.color, kind: "agent", at: expect.any(Number) } as never);
    expect(getAuthors(l.doc).get(String(idb))).toMatchObject({ id: "agent:cursor", kind: "agent" });
    // template text of an agent-created project is the server's
    expect(new Set(runs(getFiles(l.doc).get("tpl.typ")!).map((x) => x.client))).toEqual(new Set([l.serverClientId]));
  });

  test("thread writes, moves, line tools and undo run as the agent", async () => {
    const c = await setup();
    const id = (await c.store.createProject({ name: "P", templateId: "blank" })).id;
    await c.store.writeText(id, "main.typ", DOC, human);
    const t = await c.store.createThread(id, { kind: "comment", file: "main.typ", from: 0, to: 4, text: "hi" }, a);
    await c.store.insertText(id, "main.typ", { atEnd: true, text: "tail" }, a);
    await c.store.moveLines(id, { from: "main.typ", startLine: 2, endLine: 2, to: "b.typ", position: { atEnd: true } }, a);
    const l = c.store.docs.peek(id)!;
    const va = runs(getFiles(l.doc).get("b.typ")!)[0]!.client;
    expect(getAuthors(l.doc).get(String(va))?.name).toBe(a.name);
    const threadMap = l.doc.getMap("threads").get(t.id) as Y.Map<unknown>;
    expect((threadMap as unknown as { _item: { id: Y.ID } })._item.id.client).toBe(va);
    const s = (await c.store.listAgentSessions(id))[0]!;
    await c.store.undoAgentChanges(id, s.sessionId, "all", a);
    expect(l.doc.clientID).toBe(l.serverClientId);
    expect(await c.store.readText(id, "main.typ")).toBe(DOC);
    // the moved-away line was re-inserted by the undo, i.e. written as the agent
    expect(runs(getFiles(l.doc).get("main.typ")!).find((x) => x.text.includes("BBBB"))!.client).toBe(va);
  });

  test("replicates to a y-websocket client, coexists with a concurrent human edit, colour entry written once", async () => {
    const c = await setup();
    const server = serve(c.app, 0);
    try {
      const id = (await c.store.createProject({ name: "P", templateId: "blank" })).id;
      await c.store.writeText(id, "main.typ", DOC, human);
      const doc = new Y.Doc();
      const p = new WebsocketProvider(`ws://localhost:${server.port}/ws/yjs`, id, doc, { WebSocketPolyfill: WebSocket as never, disableBc: true });
      providers.push(p);
      await new Promise<void>((r) => (p.synced ? r() : p.once("synced", () => r())));
      const ct = getFiles(doc).get("main.typ")!;
      ct.insert(ct.length, "human tail\n"); // concurrent human edit from the browser
      await c.store.editText(id, "main.typ", [{ oldText: "BBBB", newText: "BBBB agent" }], a);
      await until(() => ct.toString().includes("BBBB agent") && getFiles(c.store.docs.peek(id)!.doc).get("main.typ")!.toString().includes("human tail"));
      expect(ct.toString()).toBe(getFiles(c.store.docs.peek(id)!.doc).get("main.typ")!.toString());
      const who = named(doc, ct);
      expect(who.find((x) => x.text.includes(" agent"))!.who).toBe(a.name);
      expect(runs(ct).find((x) => x.text.includes("human tail"))!.client).toBe(doc.clientID);

      // the authors entry is not rewritten on later writes (stable colour)
      const l = c.store.docs.peek(id)!;
      const va = [...l.agentClients.ids.values()][0]!;
      const before = getAuthors(l.doc).get(String(va));
      await c.store.editText(id, "main.typ", [{ oldText: "AAAA", newText: "AAAA again" }], { ...a, color: "#000000" });
      expect(getAuthors(l.doc).get(String(va))).toEqual(before!);
    } finally {
      server.stop(true);
    }
  });

  test("same id across eviction, restart (log replay) and compaction; PUD mapped exactly once", async () => {
    const dir = mkdtempSync(join(tmpdir(), "authorship-")); dirs.push(dir);
    let c = await setup(dir);
    const id = (await c.store.createProject({ name: "P", templateId: "blank" })).id;
    await c.store.writeText(id, "main.typ", DOC, human);
    for (let i = 0; i < 5; i++) await c.store.editText(id, "main.typ", [{ oldText: "AAAA", newText: `AAAA${i}` }], a);
    const first = c.store.docs.peek(id)!;
    const va = [...first.agentClients.ids.values()][0]!;
    const ids = () => ((c.store.docs.peek(id)!.doc.getMap(YKEY_COLLAB.users).get(a.name) as Y.Map<Y.Array<number>>).get("ids")!.toArray());
    expect(ids()).toEqual([va]);
    await until(() => c.store.docs.peek(id) === undefined); // evicted (compacted on eviction)
    await c.store.editText(id, "main.typ", [{ oldText: "BBBB", newText: "BBBB!" }], a);
    expect([...c.store.docs.peek(id)!.agentClients.ids.values()]).toEqual([va]);
    expect(ids()).toEqual([va]);
    c.cleanup();

    c = await setup(dir); // restart: replay persisted (compacted + appended) log
    expect(await c.store.readText(id, "main.typ")).toBe("AAAA43210\nBBBB!\nCCCC\n");
    await c.store.editText(id, "main.typ", [{ oldText: "CCCC", newText: "CCCC?" }], a);
    const l = c.store.docs.peek(id)!;
    expect([...l.agentClients.ids.values()]).toEqual([va]);
    expect(ids()).toEqual([va]);
    c.store.docs.compact(l);
    const reloaded = new Y.Doc();
    for (const row of c.db.query<{ data: Uint8Array }, [string]>("SELECT data FROM yjs_updates WHERE project_id = ? ORDER BY id").all(id)) Y.applyUpdate(reloaded, row.data);
    const who = named(reloaded, getFiles(reloaded).get("main.typ")!);
    expect(who.filter((x) => x.who === a.name).map((x) => x.text)).toEqual(["43210", "!", "?"]);
    await sleep(0);
  });
});
