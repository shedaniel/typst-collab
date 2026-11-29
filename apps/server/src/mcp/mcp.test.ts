import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Hono } from "hono";
import { createCompileService } from "../compile/service";
import { testConfig, typstBinary } from "../compile/testing/config";
import { createFakeStore } from "../compile/testing/fake-store";
import type { AppContext } from "../context";
import { AppError } from "../core/errors";
import { identityFromRequest } from "../core/identity";
import { websocket } from "../core/ws";
import { downloadUrl, FetchError } from "./safe-fetch";
import { mount } from "./index";

const haveTypst = typstBinary() !== null;
const dataDir = mkdtempSync(join(tmpdir(), "mcp-test-"));
const store = createFakeStore();
const config = testConfig(dataDir);
const ctx: AppContext = { config, store, compile: createCompileService({ config, store }), identityFromRequest };

let server: ReturnType<typeof Bun.serve>;
let url: URL;

beforeAll(async () => {
  const app = new Hono();
  app.onError((e, c) => (e instanceof AppError ? c.json({ error: { code: e.code } }, e.status as 400) : c.text(String(e), 500)));
  await mount(app, ctx);
  server = Bun.serve({ port: 0, fetch: (req, srv) => app.fetch(req, { server: srv }), websocket });
  url = new URL(`http://localhost:${server.port}/mcp`);
});

afterAll(() => {
  server.stop(true);
  store.dispose();
  rmSync(dataDir, { recursive: true, force: true });
});

async function connect(name = "test-agent", headers: Record<string, string> = {}): Promise<Client> {
  const client = new Client({ name, version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }));
  return client;
}

type Content = { type: string; text?: string; data?: string; mimeType?: string; uri?: string }[];
async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const res = await client.callTool({ name, arguments: args });
  const content = res.content as Content;
  return { isError: res.isError === true, text: content.filter((c) => c.type === "text").map((c) => c.text).join("\n"), content };
}

describe("protocol", () => {
  test("lists tools, prompt and resource template; GET/DELETE are 405", async () => {
    const client = await connect();
    const tools = (await client.listTools()).tools.map((t) => t.name);
    for (const name of [
      "list_projects", "create_project", "get_project", "rename_project", "delete_project", "list_files", "read_file", "write_file", "edit_file",
      "create_directory", "move_path", "delete_path", "search", "set_main_file", "list_assets", "upload_asset", "read_asset", "compile", "render_page",
      "export_pdf", "list_versions", "create_version", "restore_version",
    ]) expect(tools).toContain(name);
    const edit = (await client.listTools()).tools.find((t) => t.name === "edit_file")!;
    expect(edit.description).toContain("exactly once unless");
    expect(JSON.stringify(edit.inputSchema)).toContain("replaceAll");

    const prompts = await client.listPrompts();
    expect(prompts.prompts.map((p) => p.name)).toContain("typst-authoring-tips");
    const tips = await client.getPrompt({ name: "typst-authoring-tips" });
    expect(JSON.stringify(tips.messages)).toContain("the character `#` is not valid in code");
    expect((await client.listResourceTemplates()).resourceTemplates[0]!.uriTemplate).toBe("typst://{project}/{+path}");
    expect(client.getInstructions()).toContain("edit_file");
    await client.close();

    expect((await fetch(url)).status).toBe(405);
    expect((await fetch(url, { method: "DELETE" })).status).toBe(405);
    const bad = await fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: "{nope" });
    expect(bad.status).toBe(400);
  });
});

describe("project and file tools", () => {
  let client: Client;
  let id: string;
  beforeAll(async () => {
    client = await connect("Claude Code");
  });
  afterAll(() => client.close());

  test("create from template, resolve by id or case-insensitive name, helpful errors", async () => {
    const created = await call(client, "create_project", { name: "My Thesis", template: "article" });
    expect(created.isError).toBe(false);
    id = /id (\w+)/.exec(created.text)![1]!;
    expect(created.text).toContain("main.typ");

    expect((await call(client, "get_project", { project: "my thesis" })).text).toContain(`(id ${id})`);
    expect((await call(client, "get_project", { project: id })).text).toContain("main.typ");
    const missing = await call(client, "get_project", { project: "nope" });
    expect(missing).toMatchObject({ isError: true });
    expect(missing.text).toContain("My Thesis");
    expect((await call(client, "create_project", { name: "x", template: "ghost" })).text).toContain("Unknown template");
    expect((await call(client, "list_projects")).text).toContain(`${id}  "My Thesis"`);
  });

  test("write, read (ranges, numbers), list, search", async () => {
    await call(client, "write_file", { project: id, path: "chapters/intro.typ", content: "= Intro\nline two\nline three\n" });
    expect((await call(client, "read_file", { project: id, path: "chapters/intro.typ" })).text).toBe("= Intro\nline two\nline three\n");
    expect((await call(client, "read_file", { project: id, path: "chapters/intro.typ", startLine: 2, endLine: 3, lineNumbers: true })).text).toBe(
      "chapters/intro.typ lines 2-3 of 4\n2 | line two\n3 | line three",
    );
    expect((await call(client, "read_file", { project: id, path: "missing.typ" })).isError).toBe(true);
    expect((await call(client, "list_files", { project: id, path: "chapters" })).text).toContain("chapters/intro.typ");
    const found = await call(client, "search", { project: id, query: "LINE two" });
    expect(found.text).toBe("chapters/intro.typ:2: line two");
    expect((await call(client, "search", { project: id, query: "^= \\w+$", regex: true })).text).toContain("chapters/intro.typ:1: = Intro");
    expect((await call(client, "search", { project: id, query: "zzz" })).text).toContain("No matches");
    expect((await call(client, "write_file", { project: id, path: "logo.png", content: "x" })).text).toContain("upload_asset");
    expect((await call(client, "write_file", { project: id, path: "../x.typ", content: "x" })).isError).toBe(true);
  });

  test("edit_file: sequential edits, exact-match errors with candidates, atomicity", async () => {
    await call(client, "write_file", { project: id, path: "e.typ", content: '#let a = 1\n#let b = 2\n#let a2 = 1\n#show: x => x\n' });
    const ok = await call(client, "edit_file", { project: id, path: "e.typ", edits: [{ oldText: "#let b = 2", newText: "#let b = 20" }, { oldText: "b = 20", newText: "b = 21" }] });
    expect(ok.isError).toBe(false);
    expect(ok.text).toContain("2 edits applied");
    expect(ok.text).toContain("#let b = 21");
    expect(await store.readText(id, "e.typ")).toContain("#let b = 21");

    const ambiguous = await call(client, "edit_file", { project: id, path: "e.typ", edits: [{ oldText: "= 1", newText: "= 2" }] });
    expect(ambiguous).toMatchObject({ isError: true });
    expect(ambiguous.text).toContain("2 matches (line 1:");

    const before = await store.readText(id, "e.typ");
    const typo = await call(client, "edit_file", { project: id, path: "e.typ", edits: [{ oldText: "#let a = 1", newText: "#let a = 5" }, { oldText: "#show: x  =>  x", newText: "" }] });
    expect(typo.isError).toBe(true);
    expect(typo.text).toContain("Edit 2 of 2");
    expect(typo.text).toContain("whitespace differs");
    expect(await store.readText(id, "e.typ")).toBe(before);

    const all = await call(client, "edit_file", { project: id, path: "e.typ", edits: [{ oldText: "= 1", newText: "= 7", replaceAll: true }] });
    expect(all.isError).toBe(false);
    expect(await store.readText(id, "e.typ")).toContain("#let a = 7");
  });

  test("move, delete, directories, main file, versions", async () => {
    expect((await call(client, "create_directory", { project: id, path: "img" })).text).toContain("img/");
    expect((await call(client, "move_path", { project: id, from: "e.typ", to: "chapters/e.typ" })).text).toContain("Moved");
    expect((await call(client, "set_main_file", { project: id, path: "chapters/intro.typ" })).isError).toBe(false);
    expect((await call(client, "set_main_file", { project: id, path: "ghost.typ" })).isError).toBe(true);
    await call(client, "set_main_file", { project: id, path: "main.typ" });

    const v = await call(client, "create_version", { project: id, label: "before delete" });
    expect(v.text).toContain('"before delete"');
    expect((await call(client, "delete_path", { project: id, path: "chapters" })).isError).toBe(false);
    expect((await call(client, "list_files", { project: id })).text).not.toContain("chapters/");
    const versions = await call(client, "list_versions", { project: id });
    const vid = /^(\S+)\s/.exec(versions.text)![1]!;
    expect((await call(client, "restore_version", { project: id, versionId: vid })).isError).toBe(false);
    expect((await call(client, "restore_version", { project: id, versionId: "ghost" })).isError).toBe(true);
    expect((await call(client, "rename_project", { project: id, name: "Thesis" })).text).toContain("Thesis");
  });

  test("writes are attributed to the MCP client and announced in presence", async () => {
    const actor = store.actors.at(-1)!;
    expect(actor).toMatchObject({ name: "Claude Code (agent)", icon: "robot", kind: "agent" });
    expect(actor.ip).toBeTruthy();
    expect(store.presence.some((p) => p.projectId === id && p.identity.name === "Claude Code (agent)")).toBe(true);

    const other = await connect("ignored", { "X-Collab-Name": encodeURIComponent("Reviewer Bot"), "X-Collab-Color": "#ff0000" });
    await call(other, "write_file", { project: id, path: "who.typ", content: "x" });
    expect(store.actors.at(-1)).toMatchObject({ name: "Reviewer Bot (agent)", color: "#ff0000" });
    await other.close();
  });

  test("delete_project needs confirmation; resources expose project files", async () => {
    const res = await client.readResource({ uri: `typst://${id}/who.typ` });
    expect(res.contents[0]).toMatchObject({ text: "x", mimeType: "text/plain" });
    const byName = await client.readResource({ uri: `typst://${encodeURIComponent("Thesis")}/who.typ` });
    expect((byName.contents[0] as { text: string }).text).toBe("x");
    const listed = await client.listResources();
    expect(listed.resources.map((r) => r.uri)).toContain(`typst://${id}/who.typ`);
    await expect(client.readResource({ uri: `typst://${id}/nothing.typ` })).rejects.toThrow();

    expect((await call(client, "delete_project", { project: id, confirm: false })).isError).toBe(true);
    expect((await call(client, "delete_project", { project: id, confirm: true })).text).toContain("Deleted");
    expect((await call(client, "get_project", { project: id })).isError).toBe(true);
  });
});

describe("assets", () => {
  const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  let client: Client;
  let id: string;
  beforeAll(async () => {
    client = await connect();
    id = (await store.createProject({ name: "assets" })).id;
  });
  afterAll(() => client.close());

  test("upload base64 (also as data URI), list, read back as image content", async () => {
    const up = await call(client, "upload_asset", { project: id, path: "img/dot.png", base64: `data:image/png;base64,${PNG.toString("base64")}` });
    expect(up.isError).toBe(false);
    expect(up.text).toContain("image/png");
    expect((await call(client, "list_assets", { project: id })).text).toContain("img/dot.png  image/png");
    const read = await call(client, "read_asset", { project: id, path: "img/dot.png" });
    const image = read.content.find((c) => c.type === "image")!;
    expect(image.mimeType).toBe("image/png");
    expect(Buffer.from(image.data!, "base64").equals(PNG)).toBe(true);

    await call(client, "upload_asset", { project: id, path: "doc.pdf", base64: Buffer.from("%PDF-1.4").toString("base64") });
    expect((await call(client, "read_asset", { project: id, path: "doc.pdf" })).text).toContain("Not an inline-viewable image");
  });

  test("validation: exactly one source, bad base64, text formats, missing assets", async () => {
    expect((await call(client, "upload_asset", { project: id, path: "a.png" })).text).toContain("exactly one");
    expect((await call(client, "upload_asset", { project: id, path: "a.png", base64: "@@@", })).text).toContain("not valid base64");
    expect((await call(client, "upload_asset", { project: id, path: "a.csv", base64: "QQ==" })).text).toContain("write_file");
    expect((await call(client, "read_asset", { project: id, path: "nope.png" })).isError).toBe(true);
  });

  test("url uploads refuse non-http schemes, loopback and link-local targets", async () => {
    for (const bad of ["file:///etc/passwd", "ftp://example.com/x.png", "http://127.0.0.1:1/x.png", "http://localhost/x.png", "http://169.254.169.254/latest/meta-data", "http://[::1]/x"]) {
      const res = await call(client, "upload_asset", { project: id, path: "x.png", url: bad });
      expect(res.isError).toBe(true);
    }
  });

  test("downloadUrl enforces the size cap and follows redirects (non-loopback interface)", async () => {
    const lan = Object.values(networkInterfaces()).flat().find((n) => n && n.family === "IPv4" && !n.internal)?.address;
    if (!lan) return;
    const srv = Bun.serve({
      hostname: "0.0.0.0",
      port: 0,
      fetch(req) {
        const p = new URL(req.url).pathname;
        if (p === "/redirect") return new Response(null, { status: 302, headers: { location: "/big" } });
        if (p === "/loop") return new Response(null, { status: 302, headers: { location: "/loop" } });
        if (p === "/internal") return new Response(null, { status: 302, headers: { location: "http://127.0.0.1:9/x" } });
        return new Response(new Uint8Array(2000), { headers: { "content-type": "image/png; charset=x" } });
      },
    });
    try {
      const base = `http://${lan}:${srv.port}`;
      expect((await downloadUrl(`${base}/redirect`, 5000)).contentType).toBe("image/png");
      await expect(downloadUrl(`${base}/big`, 1000)).rejects.toThrow(FetchError);
      await expect(downloadUrl(`${base}/loop`, 1000)).rejects.toThrow("Too many redirects");
      await expect(downloadUrl(`${base}/internal`, 1000)).rejects.toThrow("Refusing");
      const up = await call(client, "upload_asset", { project: id, path: "net.png", url: `${base}/big` });
      expect(up.text).toContain("Uploaded net.png (image/png, 2.0 KB)");
    } finally {
      srv.stop(true);
    }
  });
});

describe.skipIf(!haveTypst)("compile tools (real typst)", () => {
  let client: Client;
  let id: string;
  beforeAll(async () => {
    client = await connect();
    id = (await store.createProject({ name: "doc" })).id;
    await store.writeText(id, "main.typ", '#set page(width: 8cm, height: 5cm)\n= Title\nhello\n#pagebreak()\nsecond\n');
  });
  afterAll(() => client.close());

  test("compile OK", async () => {
    const r = await call(client, "compile", { project: id });
    expect(r.isError).toBe(false);
    expect(r.text).toMatch(/^OK: 2 pages \(\d+ ms\)/);
  });

  test("compile errors carry location, excerpt with caret, hints", async () => {
    await store.writeText(id, "main.typ", '= Title\n#let x = 1\n#(1 + "a")\n#unknownthing\n');
    const r = await call(client, "compile", { project: id });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("FAILED: 1 error");
    expect(r.text).toContain("error main.typ:3:3: cannot add integer and string");
    expect(r.text).toContain("3 | #(1 + \"a\")");
    expect(r.text).toContain("  |   ^^^^^^^");
    await store.writeText(id, "main.typ", '#set text(font: "Nonexistent")\n#line(foo: 1)\n');
    const hinted = await call(client, "compile", { project: id });
    expect(hinted.text).toContain("unexpected argument: foo");
    await store.writeText(id, "main.typ", '#import "lib.typ": nope\n');
    await store.writeText(id, "lib.typ", "#let g() = 1\n");
    expect((await call(client, "compile", { project: id })).text).toContain("unresolved import");
  });

  test("warnings are reported next to OK", async () => {
    await store.writeText(id, "main.typ", '#set text(font: "Nonexistent Font")\nhello\n');
    const r = await call(client, "compile", { project: id });
    expect(r.text).toContain("OK: 1 page, 1 warning");
    expect(r.text).toContain("warning main.typ:1:17: unknown font family");
  });

  test("render_page returns a PNG and the page count; out of range and failures are errors", async () => {
    await store.writeText(id, "main.typ", '#set page(width: 8cm, height: 5cm)\n= Title\n#pagebreak()\nsecond\n');
    const r = await call(client, "render_page", { project: id, page: 2, ppi: 60 });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("Page 2 of 2 at 60 ppi");
    const image = r.content.find((c) => c.type === "image")!;
    expect(image.mimeType).toBe("image/png");
    expect(Buffer.from(image.data!, "base64").subarray(1, 4).toString()).toBe("PNG");

    const out = await call(client, "render_page", { project: id, page: 9 });
    expect(out).toMatchObject({ isError: true });
    expect(out.text).toContain("The document has 2 pages; page 9 does not exist");
    await store.writeText(id, "main.typ", "#panic(\"x\")");
    const failed = await call(client, "render_page", { project: id });
    expect(failed.isError).toBe(true);
    expect(failed.text).toContain("FAILED");
  });

  test("export_pdf gives the download URL", async () => {
    await store.writeText(id, "main.typ", "ok\n");
    const r = await call(client, "export_pdf", { project: id });
    expect(r.text).toContain(`http://typst.test/api/projects/${id}/export.pdf`);
    expect(r.content.find((c) => c.type === "resource_link")?.uri).toBe(`http://typst.test/api/projects/${id}/export.pdf`);
  });

  test("create from template, edit, compile, render end-to-end", async () => {
    const created = await call(client, "create_project", { name: "e2e", template: "article" });
    const pid = /id (\w+)/.exec(created.text)![1]!;
    await call(client, "edit_file", { project: pid, path: "main.typ", edits: [{ oldText: "Hello", newText: "Hello MCP" }] });
    expect((await call(client, "compile", { project: pid })).text).toContain("OK:");
    expect((await call(client, "render_page", { project: pid })).content.some((c) => c.type === "image")).toBe(true);
  });
});
