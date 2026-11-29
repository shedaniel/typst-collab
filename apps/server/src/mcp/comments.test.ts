import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Hono } from "hono";
import type { ClientIdentity } from "@typst-collab/shared";
import { makeCore, type TestCore } from "../../test/helpers";
import { mount } from "./index";

let core: TestCore;
let server: ReturnType<typeof Bun.serve>;
let client: Client;
let id: string;
const human: ClientIdentity = { name: "Alice", icon: "fox", color: "#112233", kind: "human" };
const DOC = "= Intro\nTypst is a typesetting system.\nIt is fast.\nIt is fast.\n";

beforeAll(async () => {
  core = await makeCore();
  const app = new Hono();
  await mount(app, core.ctx);
  server = Bun.serve({ port: 0, fetch: (req, srv) => app.fetch(req, { server: srv }) });
  client = new Client({ name: "review-bot", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:${server.port}/mcp`)));
  id = (await core.store.createProject({ name: "Paper", templateId: "blank", creator: human })).id;
  await core.store.writeText(id, "main.typ", DOC, human);
});
afterAll(async () => {
  await client.close();
  server.stop(true);
  core.cleanup();
});

async function call(name: string, args: Record<string, unknown>) {
  const res = await client.callTool({ name, arguments: args });
  const text = (res.content as { type: string; text?: string }[]).filter((c) => c.type === "text").map((c) => c.text).join("\n");
  return { isError: res.isError === true, text };
}

describe("comment tools", () => {
  test("listed, and instructions/tips mention reviewing and agent sessions", async () => {
    const names = (await client.listTools()).tools.map((t) => t.name);
    for (const n of ["list_comments", "add_comment", "reply_to_comment", "resolve_comment", "accept_suggestion", "get_activity"]) expect(names).toContain(n);
    expect(client.getInstructions()).toContain("list_comments");
    expect(client.getInstructions()).toContain("agent session");
    const tips = JSON.stringify((await client.getPrompt({ name: "typst-authoring-tips" })).messages);
    expect(tips).toContain("list_comments");
  });

  test("agent reads a human comment, replies and resolves it", async () => {
    const t = await core.store.createThread(id, { kind: "comment", file: "main.typ", from: 8, to: 14, text: "Should we say *markup-based*?" }, human);
    const listed = await call("list_comments", { project: "Paper" });
    expect(listed.isError).toBe(false);
    expect(listed.text).toContain(`[${t.id}] comment · main.typ:2 · open · by Alice`);
    expect(listed.text).toContain('on: "Typst "');
    expect(listed.text).toContain("Alice: Should we say *markup-based*?");

    const reply = await call("reply_to_comment", { project: id, threadId: t.id, text: "Good idea, done." });
    expect(reply.text).toContain("↳ review-bot (agent): Good idea, done.");
    expect((await call("resolve_comment", { project: id, threadId: t.id })).text).toBe(`Resolved ${t.id}.`);
    const after = (await core.store.listThreads(id, { includeResolved: true })).find((x) => x.id === t.id)!;
    expect(after.resolved).toBe(true);
    expect(after.resolvedBy).toMatchObject({ name: "review-bot (agent)", kind: "agent" });
    expect(after.messages.at(-1)!.author.kind).toBe("agent");
    expect((await call("list_comments", { project: id })).text).not.toContain(t.id);
    expect((await call("list_comments", { project: id, includeResolved: true })).text).toContain(`${t.id}] comment · main.typ:2 · resolved by review-bot (agent)`);
    expect((await call("reply_to_comment", { project: id, threadId: "missing", text: "x" })).isError).toBe(true);
  });

  test("add_comment anchors by quote (unique / occurrence) and by line range", async () => {
    const amb = await call("add_comment", { project: id, file: "main.typ", quote: "It is fast.", text: "dup" });
    expect(amb.isError).toBe(true);
    expect(amb.text).toContain("occurs 2 times");
    expect(amb.text).toContain("lines 3, 4");

    const byOcc = await call("add_comment", { project: id, file: "main.typ", quote: "It is fast.", occurrence: 2, text: "Repeated sentence" });
    expect(byOcc.isError).toBe(false);
    expect(byOcc.text).toContain("main.typ:4 ·");

    const byLines = await call("add_comment", { project: id, file: "main.typ", startLine: 2, endLine: 3, text: "Rephrase" });
    expect(byLines.text).toContain("main.typ:2-3");
    const threads = await core.store.listThreads(id);
    const rl = threads.find((t) => t.messages[0]?.text === "Rephrase")!;
    expect(rl.range!.text).toBe("Typst is a typesetting system.\nIt is fast.");
    expect(rl.author).toMatchObject({ kind: "agent", icon: "robot" });

    const pin = await call("add_comment", { project: id, file: "main.typ", kind: "pin", line: 1, text: "Title here" });
    expect(pin.text).toContain("pin · main.typ:1");
    expect((await call("add_comment", { project: id, file: "main.typ", quote: "nope", text: "x" })).text).toContain("not found");
    expect((await call("add_comment", { project: id, file: "main.typ", text: "no anchor" })).isError).toBe(true);
    expect((await call("add_comment", { project: id, file: "missing.typ", line: 1, text: "x" })).isError).toBe(true);
    // comments alone do not start an agent session
    expect((await core.store.listVersions(id)).some((v) => v.kind === "agent")).toBe(false);
  });

  test("suggestions: agent proposes, human-made suggestion accepted by the agent starts an agent session", async () => {
    const proposed = await call("add_comment", { project: id, file: "main.typ", kind: "suggestion", quote: "= Intro", replacement: "= Introduction", text: "Longer heading" });
    expect(proposed.text).toContain('replace with: "= Introduction"');
    const fromHuman = await core.store.createThread(id, { kind: "suggestion", file: "main.typ", from: 8, to: 13, replacement: "Typst (the language)" }, human);
    const acc = await call("accept_suggestion", { project: id, threadId: fromHuman.id });
    expect(acc.isError).toBe(false);
    expect(await core.store.readText(id, "main.typ")).toContain("Typst (the language) is a typesetting system.");
    expect((await call("accept_suggestion", { project: id, threadId: fromHuman.id })).text).toContain("already accepted");
    const baseline = (await core.store.listVersions(id)).find((v) => v.kind === "agent")!;
    expect(baseline.label).toBe("Before review-bot (agent)");
    expect((await core.store.getVersion(id, baseline.id))!.files["main.typ"]).toBe(DOC);
  });

  test("get_activity lists comments, edits and the agent session", async () => {
    const out = await call("get_activity", { project: id, limit: 50 });
    expect(out.isError).toBe(false);
    expect(out.text).toContain("agent-session");
    expect(out.text).toContain("review-bot (agent)  main.typ  accepted a suggestion");
    expect(out.text).toMatch(/agent-session review-bot \(agent\)  started an agent session  \(version \w+\)/);
    expect(out.text).toContain("Alice  main.typ  +");
    expect(out.text).toMatch(/comment\s+review-bot \(agent\)\s+main\.typ\s+replied: “Good idea, done\.”/);
  });
});
