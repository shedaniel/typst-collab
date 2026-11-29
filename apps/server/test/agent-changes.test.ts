import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Hono } from "hono";
import type { ActivityEvent, AgentChange, AgentSessionSummary, ClientIdentity } from "@typst-collab/shared";
import { MAX_CHANGES_PER_SESSION } from "../src/core/agent-changes";
import { mount as mountMcp } from "../src/mcp";
import { makeCore, type TestCore } from "./helpers";

let core: TestCore;
let id: string;
const human: ClientIdentity = { name: "Brian", icon: "fox", color: "#112233", kind: "human" };
const agent: ClientIdentity = { name: "claude-code (agent)", icon: "robot", color: "#445566", kind: "agent" };
const other: ClientIdentity = { name: "cursor (agent)", icon: "robot", color: "#665544", kind: "agent" };
const store = () => core.store;
const DOC = "= Title\n\nIntro paragraph.\n\nMiddle paragraph.\n\nEnd paragraph.\n";

beforeEach(async () => {
  core = await makeCore();
  id = (await store().createProject({ name: "P", templateId: "blank", creator: human })).id;
  await store().writeText(id, "main.typ", DOC, human);
});
afterEach(() => core.cleanup());

async function only(): Promise<{ s: AgentSessionSummary; changes: AgentChange[] }> {
  const sessions = await store().listAgentSessions(id);
  expect(sessions).toHaveLength(1);
  return { s: sessions[0]!, changes: await store().listAgentChanges(id, sessions[0]!.sessionId) };
}

describe("agent change log", () => {
  test("interleaved agent and human edits: only the agent's hunks are recorded; undo keeps the human edits", async () => {
    await store().editText(id, "main.typ", [{ oldText: "Intro paragraph.", newText: "Intro paragraph, improved by the agent." }], agent);
    await store().editText(id, "main.typ", [{ oldText: "End paragraph.", newText: "End paragraph.\nBrian's addition." }], human);
    await store().editText(id, "main.typ", [{ oldText: "Middle paragraph.", newText: "Middle (agent)." }], agent);
    await store().editText(id, "main.typ", [{ oldText: "= Title", newText: "= Brian's title" }], human);
    await store().writeText(id, "notes.typ", "only Brian touched this", human);

    const { s, changes } = await only();
    expect(s).toMatchObject({ baselineVersionId: s.sessionId, actor: { name: agent.name }, changeCount: 2, files: [{ path: "main.typ", kind: "edit", added: 2, removed: 2 }] });
    expect(changes.map((c) => c.hunks)).toEqual([
      [expect.objectContaining({ oldStart: 3, oldText: "Intro paragraph.", newStart: 3, newText: "Intro paragraph, improved by the agent." })],
      [expect.objectContaining({ oldStart: 5, oldText: "Middle paragraph.", newText: "Middle (agent)." })],
    ]);
    expect(JSON.stringify(changes)).not.toContain("Brian");
    expect(changes[0]!.id).toBeLessThan(changes[1]!.id);

    const r = await store().undoAgentChanges(id, s.sessionId, "all", agent);
    expect(r).toEqual({ reverted: changes.map((c) => c.id), partial: [], conflicts: [] });
    expect(await store().readText(id, "main.typ")).toBe("= Brian's title\n\nIntro paragraph.\n\nMiddle paragraph.\n\nEnd paragraph.\nBrian's addition.\n");
    expect((await only()).changes).toEqual([]);
  });

  test("a human edit inside an agent hunk is a conflict, the rest is undone", async () => {
    await store().editText(id, "main.typ", [{ oldText: "Intro paragraph.", newText: "Agent intro." }, { oldText: "End paragraph.", newText: "Agent end." }], agent);
    await store().editText(id, "main.typ", [{ oldText: "Agent end.", newText: "Agent end, fixed by Brian." }], human);
    const { s, changes } = await only();
    const r = await store().undoAgentChanges(id, s.sessionId, [changes[0]!.id], agent);
    expect(r.partial).toEqual([{ id: changes[0]!.id, path: "main.typ", skipped: [{ newStart: 7, reason: "changed" }] }]);
    expect(await store().readText(id, "main.typ")).toBe("= Title\n\nIntro paragraph.\n\nMiddle paragraph.\n\nAgent end, fixed by Brian.\n");
    expect((await only()).changes[0]!.hunks).toHaveLength(1); // the conflicting hunk stays in the log
  });

  test("sessions with only human edits have no changes; no-op agent writes record nothing", async () => {
    await store().writeText(id, "main.typ", DOC + "more\n", human);
    expect(await store().listAgentSessions(id)).toEqual([]);
    await store().writeText(id, "main.typ", DOC + "more\n", agent); // identical content
    const { s, changes } = await only();
    expect(s.changeCount).toBe(0);
    expect(changes).toEqual([]);
  });

  test("two agents writing concurrently are attributed to their own sessions", async () => {
    await Promise.all([
      store().writeText(id, "a.typ", "from A", agent),
      store().writeText(id, "b.typ", "from B", other),
      store().editText(id, "main.typ", [{ oldText: "Intro", newText: "A-Intro" }], agent),
      store().editText(id, "main.typ", [{ oldText: "Middle", newText: "B-Middle" }], other),
      store().writeText(id, "c.typ", "human", human),
    ]);
    const sessions = await store().listAgentSessions(id);
    expect(sessions.map((s) => s.actor.name).sort()).toEqual([agent.name, other.name].sort());
    for (const s of sessions) {
      const changes = await store().listAgentChanges(id, s.sessionId);
      const text = JSON.stringify(changes.map((c) => [c.path, c.content, c.hunks?.map((h) => [h.oldText, h.newText])])); // context lines may show others' text
      if (s.actor.name === agent.name) { expect(text).toContain("A-Intro"); expect(text).not.toContain("B-Middle"); expect(s.files.map((f) => f.path)).toEqual(["a.typ", "main.typ"]); }
      else { expect(text).toContain("B-Middle"); expect(text).not.toContain("A-Intro"); expect(s.files.map((f) => f.path)).toEqual(["b.typ", "main.typ"]); }
      expect(text).not.toContain("c.typ");
    }
  });

  test("create / move / delete / assets / line tools / restore are recorded and undoable", async () => {
    await store().writeText(id, "figs/a.typ", "#figure[a]", agent);
    await store().moveLines(id, { from: "main.typ", startLine: 5, endLine: 5, to: "figs/a.typ", position: { atEnd: true } }, agent);
    await store().move(id, "figs/a.typ", "figs/b.typ", agent);
    await store().putAsset(id, "img/x.png", new Uint8Array([1, 2]), "image/png", agent);
    await store().putAsset(id, "img/x.png", new Uint8Array([3, 4]), "image/png", agent);
    await store().writeText(id, "gone.typ", "bye", human);
    await store().remove(id, "gone.typ", agent);
    const { s, changes } = await only();
    expect(changes.map((c) => `${c.kind}:${c.fromPath ? `${c.fromPath}>` : ""}${c.path}`)).toEqual([
      "create:figs/a.typ", "edit:main.typ", "edit:figs/a.typ", "move:figs/a.typ>figs/b.typ", "asset-put:img/x.png", "asset-put:img/x.png", "delete:gone.typ",
    ]);
    expect(changes[0]!.content).toBe("#figure[a]");
    expect(changes[1]!.hunks![0]).toMatchObject({ oldText: "Middle paragraph.\n", oldLines: 2, newText: "", newLines: 0 }); // delete-hunk in the source (+ the doubled blank line)
    expect(changes[2]!.hunks![0]).toMatchObject({ oldText: "", newText: "Middle paragraph.", oldLines: 0 }); // insert-hunk in the target
    expect(changes[5]!.previousAssetHash).toBe(changes[4]!.assetHash);
    expect(changes[6]!.content).toBe("bye");
    expect(s.files).toEqual([
      { path: "figs/b.typ", kind: "create", added: 2, removed: 0 },
      { path: "gone.typ", kind: "delete", added: 0, removed: 1 },
      { path: "img/x.png", kind: "asset", added: 0, removed: 0 },
      { path: "main.typ", kind: "edit", added: 0, removed: 2 },
    ]);
    // blobs of agent changes are kept by GC
    expect(store().agentChanges.referencedHashes(id)).toEqual(new Set([changes[4]!.assetHash!, changes[5]!.assetHash!]));

    const r = await store().undoAgentChanges(id, s.sessionId, "all", agent);
    expect(r.conflicts).toEqual([]);
    const all = await store().readAll(id);
    expect(Object.keys(all.files).sort()).toEqual(["gone.typ", "main.typ"]);
    expect(all.files["main.typ"]).toBe(DOC);
    expect(all.assets).toEqual({});

    await store().writeText(id, "main.typ", "agent rewrite", agent);
    const v = await store().createVersion(id, { label: "x" });
    await store().writeText(id, "main.typ", "later", human);
    await store().restoreVersion(id, v.id, agent);
    const last = (await only()).changes.at(-1)!;
    expect(last.hunks![0]).toMatchObject({ oldText: "later", newText: "agent rewrite" });
  });

  test("agent-change SSE events are emitted (not stored); endpoints return the contract shapes", async () => {
    const seen: ActivityEvent[] = [];
    const off = store().subscribeActivity(id, (e) => seen.push(e));
    await store().writeText(id, "main.typ", DOC.replace("End", "Fin"), agent);
    off();
    const ev = seen.find((e) => e.kind === "agent-change")!;
    expect(ev).toMatchObject({ kind: "agent-change", path: "main.typ", detail: "edit main.typ", actor: { name: agent.name } });
    expect((await store().listActivity(id, { limit: 500 })).some((e) => e.kind === "agent-change")).toBe(false);

    const sessions = (await (await core.app.request(`/api/projects/${id}/agent-sessions`)).json()) as AgentSessionSummary[];
    expect(sessions).toHaveLength(1);
    expect(ev.versionId).toBe(sessions[0]!.sessionId);
    expect(Object.keys(sessions[0]!).sort()).toEqual(["actor", "baselineVersionId", "changeCount", "files", "lastChangeAt", "sessionId", "startedAt"]);
    const url = `/api/projects/${id}/agent-sessions/${sessions[0]!.sessionId}/changes`;
    const changes = (await (await core.app.request(url)).json()) as AgentChange[];
    expect(changes).toHaveLength(1);
    expect(Object.keys(changes[0]!).sort()).toEqual(["actor", "at", "hunks", "id", "kind", "path", "sessionId"]);
    expect(await (await core.app.request(`${url}?after=${changes[0]!.id}`)).json()).toEqual([]);
    expect((await core.app.request(`/api/projects/${id}/agent-sessions/nope/changes`)).status).toBe(404);
    expect((await core.app.request(`${url}?after=x`)).status).toBe(400);
  });

  test("pruning: rows go with their baseline version, and are capped per session", async () => {
    await store().writeText(id, "main.typ", "1", agent);
    const { s } = await only();
    const repo = store().agentChanges;
    const many = Array.from({ length: MAX_CHANGES_PER_SESSION + 5 }, (_, i) => ({ kind: "edit" as const, path: `f${i}.typ`, data: {}, added: 0, removed: 0 }));
    repo.insert(id, s.sessionId, agent, Date.now(), many);
    expect(repo.list(id, s.sessionId)).toHaveLength(MAX_CHANGES_PER_SESSION);
    expect(repo.list(id, s.sessionId)[0]!.path).not.toBe("main.typ"); // oldest dropped first
    store().versions.remove(id, s.sessionId);
    repo.prune(id);
    expect(repo.list(id, s.sessionId)).toEqual([]);
  });
});

describe("MCP list_my_changes / undo_my_changes", () => {
  test("an agent sees and undoes only its own work", async () => {
    const app = new Hono();
    await mountMcp(app, core.ctx);
    const server = Bun.serve({ port: 0, fetch: (req, srv) => app.fetch(req, { server: srv }) });
    const client = new Client({ name: "claude-code", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:${server.port}/mcp`)));
    const call = async (name: string, args: Record<string, unknown>) => {
      const r = await client.callTool({ name, arguments: args });
      return { isError: r.isError === true, text: (r.content as { text?: string }[]).map((c) => c.text).join("\n") };
    };
    try {
      expect((await call("list_my_changes", { project: id })).text).toContain("have not changed");
      await call("edit_file", { project: id, path: "main.typ", edits: [{ oldText: "Intro paragraph.", newText: "Agent intro." }] });
      await call("write_file", { project: id, path: "new.typ", content: "x" });
      await store().editText(id, "main.typ", [{ oldText: "End paragraph.", newText: "Brian's end." }], human);
      const list = await call("list_my_changes", { project: id });
      expect(list.text).toContain("2 changes.");
      expect(list.text).toMatch(/#\d+ {2}\S+ {2}edit main\.typ {2}\(line 3: −1 \+1\)/);
      expect(list.text).toMatch(/create new\.typ {2}\(1 lines\)/);
      expect(list.text).not.toContain("Brian");
      const firstId = Number(/#(\d+)/.exec(list.text)![1]);
      expect((await call("undo_my_changes", { project: id })).isError).toBe(true);
      const u1 = await call("undo_my_changes", { project: id, changeIds: [firstId] });
      expect(u1.text).toContain(`Reverted 1 change (#${firstId})`);
      expect(await store().readText(id, "main.typ")).toBe(DOC.replace("End paragraph.", "Brian's end."));
      const u2 = await call("undo_my_changes", { project: id, all: true });
      expect(u2.text).toContain("Reverted 1 change");
      expect(await store().readText(id, "new.typ")).toBeNull();
      expect((await call("list_my_changes", { project: id })).text).toContain("Nothing left to undo");
    } finally {
      await client.close();
      server.stop(true);
    }
  });
});
