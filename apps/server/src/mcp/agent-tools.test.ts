import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Hono } from "hono";
import type { ClientIdentity } from "@typst-collab/shared";
import { makeCore, type TestCore } from "../../test/helpers";
import { createCompileService } from "../compile/service";
import { typstBinary, testFontDir } from "../compile/testing/config";
import type { AppContext } from "../context";
import { mount } from "./index";

const typst = typstBinary();
let core: TestCore;
let server: ReturnType<typeof Bun.serve>;
let client: Client;
const human: ClientIdentity = { name: "Alice", icon: "fox", color: "#112233", kind: "human" };
const ME = "Robo (agent)";

async function connect(name: string, headers: Record<string, string> = {}) {
  const c = new Client({ name, version: "1.0.0" });
  await c.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:${server.port}/mcp`), { requestInit: { headers } }));
  return c;
}

beforeAll(async () => {
  core = await makeCore();
  const config = { ...core.config, typstBin: typst ?? "typst", fontDir: testFontDir() };
  const ctx: AppContext = { ...core.ctx, config, compile: createCompileService({ config, store: core.store }) };
  const app = new Hono();
  await mount(app, ctx);
  server = Bun.serve({ port: 0, fetch: (req, srv) => app.fetch(req, { server: srv }) });
  client = await connect("whatever", { "x-collab-name": encodeURIComponent("Robo") });
});
afterAll(async () => {
  await client.close();
  server.stop(true);
  core.cleanup();
});

async function call(name: string, args: Record<string, unknown>, c = client) {
  const res = await c.callTool({ name, arguments: args });
  const text = (res.content as { type: string; text?: string }[]).filter((x) => x.type === "text").map((x) => x.text).join("\n");
  return { isError: res.isError === true, text };
}
async function project(name: string, files: Record<string, string>) {
  const id = (await core.store.createProject({ name, templateId: "blank", creator: human })).id;
  for (const [p, t] of Object.entries(files)) await core.store.writeText(id, p, t, human);
  return id;
}
const read = (id: string, p: string) => core.store.readText(id, p);

describe("tool list", () => {
  test("new tools are registered", async () => {
    const names = (await client.listTools()).tools.map((t) => t.name);
    for (const n of ["reanchor_comment", "move_lines", "replace_lines", "insert_text", "locate", "document_outline"]) expect(names).toContain(n);
    for (const n of ["move_lines", "locate", "needsResponse", "reanchor_comment"]) expect(client.getInstructions()).toContain(n);
    const tips = JSON.stringify((await client.getPrompt({ name: "typst-authoring-tips" })).messages);
    for (const n of ["needsResponse", "move_lines", "reanchor_comment", "locate"]) expect(tips).toContain(n);
  });
});

describe("read_file never truncates silently", () => {
  test("full long lines with lineNumbers, explicit [cut] notes beyond the limit, columns to fetch the rest", async () => {
    const mid = `A${"x".repeat(298)}Z`; // 300 chars: was cut at 200 with "…" before
    const huge = `S${"y".repeat(29_998)}E`;
    const id = await project("long", { "main.typ": `short\n${mid}\n${huge}\nend` });
    const r1 = await call("read_file", { project: id, path: "main.typ", lineNumbers: true, endLine: 2 });
    expect(r1.text).toContain(`2 | ${mid}`);
    expect(r1.text).not.toContain("…");
    const r2 = await call("read_file", { project: id, path: "main.typ", lineNumbers: true });
    expect(r2.text).toContain("[cut] line 3 has 30000 characters; shown columns 1-20000. Rest: startLine=3, endLine=3, startColumn=20001");
    expect(r2.text).toContain("4 | end");
    const rest = await call("read_file", { project: id, path: "main.typ", startLine: 3, endLine: 3, startColumn: 20001 });
    expect(rest.text).toBe(`main.typ lines 3-3 of 4, columns 20001-end\n${huge.slice(20000)}`);
    const full = await call("read_file", { project: id, path: "main.typ", startLine: 3, endLine: 3, maxLineLength: 40_000 });
    expect(full.text.split("\n")[1]).toBe(huge);
    // plain read returns the exact file unless something had to be cut
    expect((await call("read_file", { project: id, path: "main.typ", endLine: 2 })).text).toBe(`main.typ lines 1-2 of 4\nshort\n${mid}`);
    const big = await project("big", { "big.typ": Array.from({ length: 3000 }, (_, i) => `line ${i + 1} ${"z".repeat(100)}`).join("\n") });
    const capped = await call("read_file", { project: big, path: "big.typ" });
    expect(capped.text).toMatch(/\[cut\] output capped at ~200 KB: returned lines 1-\d+ of 3000\. Continue with startLine=\d+/);
  });
});

describe("comment anchors survive or are reported", () => {
  test("edit that deletes the anchored text warns, list_comments flags it, reanchor_comment repairs it", async () => {
    const id = await project("orphan", { "main.typ": "Intro.\nThis sentence is wrong.\nOutro.\n" });
    const t = await core.store.createThread(id, { kind: "comment", file: "main.typ", from: 7, to: 30, text: "Fix this" }, human);
    const edit = await call("edit_file", { project: id, path: "main.typ", edits: [{ oldText: "This sentence is wrong.\n", newText: "" }] });
    expect(edit.isError).toBe(false);
    expect(edit.text).toContain("Comment threads affected:");
    expect(edit.text).toContain(`⚠ [${t.id}] comment by Alice on main.typ:2: its anchored text was deleted (last known quote: "This sentence is wrong.")`);
    const list = await call("list_comments", { project: id });
    expect(list.text).toContain(`[${t.id}] comment · main.typ (anchor lost)`);
    expect(list.text).toContain(`⚠ anchor lost; last known quote: "This sentence is wrong."`);
    expect(list.text).toContain("1 with lost anchor");

    await core.store.writeText(id, "main.typ", "Intro.\nThis sentence is right.\nOutro.\n", human);
    const re = await call("reanchor_comment", { project: id, threadId: t.id, file: "main.typ", quote: "sentence is right" });
    expect(re.text).toContain("main.typ:2");
    const after = (await core.store.listThreads(id)).find((x) => x.id === t.id)!;
    expect(after).toMatchObject({ orphaned: false, resolved: false });
    expect(after.range!.text).toBe("sentence is right");
    expect(after.messages[0]!.text).toBe("Fix this");

    const changed = await call("edit_file", { project: id, path: "main.typ", edits: [{ oldText: "is right", newText: "is correct" }] });
    expect(changed.text).toContain(`anchored text changed from "sentence is right" to "sentence is correct"`);
  });

  test("move_path moves threads with the file; delete_path orphans them", async () => {
    const id = await project("mv", { "a.typ": "alpha beta\n" });
    const t = await core.store.createThread(id, { kind: "comment", file: "a.typ", from: 6, to: 10, text: "beta?" }, human);
    const mv = await call("move_path", { project: id, from: "a.typ", to: "ch/b.typ" });
    expect(mv.text).toContain(`↪ [${t.id}] comment by Alice: re-anchored with its file, a.typ:1 → ch/b.typ:1`);
    expect((await core.store.listThreads(id))[0]!.range!.text).toBe("beta");
    const del = await call("delete_path", { project: id, path: "ch" });
    expect(del.text).toContain(`⚠ [${t.id}] comment by Alice on ch/b.typ:1: its anchored text was deleted`);
  });
});

describe("line tools", () => {
  const DOC = [
    "= Results", //1
    "", //2
    "Some text.", //3
    "", //4
    "#figure(", //5
    "  image(\"cat.png\"),", //6
    "  caption: [A cat],", //7
    ") <fig:cat>", //8
    "", //9
    "More text.", //10
    "",
  ].join("\n");

  test("move_lines moves a figure into a new file and re-anchors the comment on it", async () => {
    const id = await project("ml", { "main.typ": DOC });
    const at = DOC.indexOf("A cat");
    const t = await core.store.createThread(id, { kind: "comment", file: "main.typ", from: at, to: at + 5, text: "Better caption?" }, human);
    const keep = await core.store.createThread(id, { kind: "comment", file: "main.typ", from: DOC.indexOf("More"), to: DOC.indexOf("More") + 4, text: "stays" }, human);
    const r = await call("move_lines", { project: id, fromPath: "main.typ", startLine: 5, endLine: 8, toPath: "figs/cat.typ", atEnd: true, expectedFirstLine: "#figure(" });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("Moved 4 line(s) from main.typ:5-8 to figs/cat.typ lines 1-4 (new file).");
    expect(r.text).toContain(`↪ [${t.id}] comment by Alice: re-anchored with the moved lines, main.typ:7 → figs/cat.typ:3`);
    expect(r.text).not.toContain(`[${keep.id}]`);
    expect(await read(id, "figs/cat.typ")).toBe("#figure(\n  image(\"cat.png\"),\n  caption: [A cat],\n) <fig:cat>");
    expect(await read(id, "main.typ")).toBe("= Results\n\nSome text.\n\nMore text.\n"); // no doubled blank line
    const threads = await core.store.listThreads(id);
    expect(threads.find((x) => x.id === t.id)).toMatchObject({ anchor: { file: "figs/cat.typ" }, orphaned: false, range: { text: "A cat", startLine: 3 } });
    expect(threads.find((x) => x.id === keep.id)!.range!.text).toBe("More");
    // one atomic write: a single agent baseline
    expect((await core.store.listVersions(id)).filter((v) => v.kind === "agent")).toHaveLength(1);
  });

  test("move_lines within a file, with separate, after a quote; rejects targets inside the range and stale guards", async () => {
    const id = await project("ml2", { "main.typ": DOC });
    const r = await call("move_lines", { project: id, fromPath: "main.typ", startLine: 10, endLine: 10, toPath: "main.typ", afterQuote: "Some text.", separate: true });
    expect(r.isError).toBe(false);
    expect(await read(id, "main.typ")).toBe("= Results\n\nSome text.\n\nMore text.\n\n#figure(\n  image(\"cat.png\"),\n  caption: [A cat],\n) <fig:cat>\n");
    expect((await call("move_lines", { project: id, fromPath: "main.typ", startLine: 7, endLine: 10, toPath: "main.typ", afterLine: 8 })).text).toContain("inside the moved lines");
    expect((await call("move_lines", { project: id, fromPath: "main.typ", startLine: 1, endLine: 1, toPath: "main.typ", atEnd: true, expectedFirstLine: "= Other" })).text).toContain("guard failed");
    expect((await call("move_lines", { project: id, fromPath: "main.typ", startLine: 1, endLine: 1, toPath: "x.typ" })).text).toContain("exactly one position");
  });

  test("replace_lines with guards; insert_text by line and inline", async () => {
    const id = await project("rl", { "main.typ": "a\nb\nc\nd\n" });
    const bad = await call("replace_lines", { project: id, path: "main.typ", startLine: 2, endLine: 3, newText: "X", expectedFirstLine: "zzz" });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain('expectedFirstLine guard failed: line 2 of main.typ is now "b"');
    expect(bad.text).toContain("2 | b");
    expect(await read(id, "main.typ")).toBe("a\nb\nc\nd\n");
    const ok = await call("replace_lines", { project: id, path: "main.typ", startLine: 2, endLine: 3, newText: "B1\nB2\nB3", expectedFirstLine: " b ", expectedLastLine: "c" });
    expect(ok.text).toContain("Replaced lines 2-3 with 3 line(s), now lines 2-4");
    expect(await read(id, "main.typ")).toBe("a\nB1\nB2\nB3\nd\n");
    await call("replace_lines", { project: id, path: "main.typ", startLine: 2, endLine: 3, newText: "" });
    expect(await read(id, "main.typ")).toBe("a\nB3\nd\n");
    await call("insert_text", { project: id, path: "main.typ", afterLine: 1, text: "new line\n" });
    await call("insert_text", { project: id, path: "main.typ", atEnd: true, text: "tail" });
    await call("insert_text", { project: id, path: "main.typ", atStart: true, text: "head" });
    await call("insert_text", { project: id, path: "main.typ", afterQuote: "B3", text: "!" });
    expect(await read(id, "main.typ")).toBe("head\na\nnew line\nB3!\nd\ntail\n");
    expect((await call("insert_text", { project: id, path: "main.typ", afterQuote: "nope", text: "x" })).text).toContain("Quote not found");
  });
});

describe("list_comments status for re-review", () => {
  test("needsResponse / unreadOnly / since use the calling agent identity", async () => {
    const id = await project("rev", { "main.typ": "one two three four\n" });
    const a = await core.store.createThread(id, { kind: "comment", file: "main.typ", from: 0, to: 3, text: "Q1" }, human);
    const b = await core.store.createThread(id, { kind: "comment", file: "main.typ", from: 4, to: 7, text: "Q2" }, human);
    const c = await core.store.createThread(id, { kind: "comment", file: "main.typ", from: 8, to: 13, text: "Q3" }, human);
    await call("reply_to_comment", { project: id, threadId: b.id, text: "Done" });
    await call("reply_to_comment", { project: id, threadId: c.id, text: "Done too" });
    const mark = Date.now();
    await Bun.sleep(5);
    await core.store.replyThread(id, c.id, "Not quite", human);
    await core.store.replyThread(id, c.id, "See line 2", human);

    const all = await call("list_comments", { project: id });
    expect(all.text).toContain(`3 threads in "rev" (2 need your response); you are ${ME}:`);
    expect(all.text).toMatch(new RegExp(`\\[${b.id}\\][^\\n]*· 2 msgs · last: ${ME.replace(/[()]/g, "\\$&")} `));
    expect(all.text).toMatch(new RegExp(`\\[${c.id}\\][^\\n]*· 4 msgs · last: Alice [^·]+· 2 new since your last message · needs your response`));

    const need = await call("list_comments", { project: id, needsResponse: true });
    expect(need.text).toContain(`[${a.id}]`);
    expect(need.text).toContain(`[${c.id}]`);
    expect(need.text).not.toContain(`[${b.id}]`);
    const unread = await call("list_comments", { project: id, unreadOnly: true });
    expect(unread.text).toContain(`[${c.id}]`);
    expect(unread.text).toContain(`[${a.id}]`); // never answered: every message is new
    const since = await call("list_comments", { project: id, since: new Date(mark).toISOString() });
    expect(since.text).toContain(`[${c.id}]`);
    expect(since.text).not.toContain(`[${a.id}]`);

    // a different agent identity sees everything as needing a response
    const other = await connect("other-bot");
    const theirs = await call("list_comments", { project: id, needsResponse: true }, other);
    expect(theirs.text).toContain("3 threads needing your response");
    await other.close();
    await core.store.resolveThread(id, a.id, true, human);
    expect((await call("list_comments", { project: id, needsResponse: true })).text).not.toContain(`[${a.id}]`);
  });
});

describe.skipIf(!typst)("locate / document_outline (real typst)", () => {
  const MAIN = `#set page(width: 10cm, height: 6cm)
#set heading(numbering: "1.1")
#set math.equation(numbering: "(1)")
= Intro <intro>
See @fig:cat and @eq:energy.
#pagebreak()
== Details
#include "figs/cat.typ"
$ E = m c^2 $ <eq:energy>
#pagebreak()
= End
Back to @intro and @fig:cat.
`;
  const FIG = `#figure(rect[cat], caption: [A *cat* picture]) <fig:cat>\n`;

  test("label pages, kinds, captions, definitions and references", async () => {
    const id = await project("loc", { "main.typ": MAIN, "figs/cat.typ": FIG });
    const r = await call("locate", { project: id, label: "@fig:cat" });
    expect(r.isError).toBe(false);
    expect(r.text).toContain(`"loc" has 3 pages.`);
    expect(r.text).toContain(`<fig:cat>  figure (image) 1  page 2  figs/cat.typ:1 "A cat picture"`);
    expect(r.text).toContain("referenced on pages 1, 3 from main.typ:5, main.typ:12");
    const eq = await call("locate", { project: id, label: "eq:energy" });
    expect(eq.text).toContain("<eq:energy>  equation (1)  page 2  main.typ:9");
    const all = await call("locate", { project: id });
    expect(all.text).toContain("3 labelled elements:");
    expect(all.text).toContain("<intro>  heading 1  page 1  main.typ:4 \"Intro\"");
    const q = await call("locate", { project: id, query: "details" });
    expect(q.text).toContain(`heading 1.1 "Details"  page 2  main.typ:7`);
    const missing = await call("locate", { project: id, label: "fig:dog" });
    expect(missing.isError).toBe(true);
    expect(missing.text).toContain("Similar labels: <fig:cat>");

    const outline = await call("document_outline", { project: id });
    expect(outline.text).toBe(`"loc": 3 pages, 3 headings:\n1 Intro  (p. 1, main.typ:4, <intro>)\n  1.1 Details  (p. 2, main.typ:7)\n2 End  (p. 3, main.typ:11)`);
    // the probe never touches the project
    expect(Object.keys((await core.store.readAll(id)).files).sort()).toEqual(["figs/cat.typ", "main.typ"]);
  });

  test("cached per content; recomputed after edits; compile errors are reported", async () => {
    const id = await project("loc2", { "main.typ": MAIN, "figs/cat.typ": FIG });
    const t0 = performance.now();
    await call("document_outline", { project: id });
    const first = performance.now() - t0;
    const t1 = performance.now();
    await call("document_outline", { project: id });
    expect(performance.now() - t1).toBeLessThan(Math.max(first, 50));
    await core.store.writeText(id, "figs/cat.typ", `#pagebreak()\n${FIG}`, human);
    expect((await call("locate", { project: id, label: "fig:cat" })).text).toContain("page 3");
    await core.store.writeText(id, "main.typ", "#let x = (\n", human);
    const bad = await call("locate", { project: id });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain("The document must compile");
  });
});
