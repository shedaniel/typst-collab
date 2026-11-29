/**
 * End to end: the real core (Yjs doc manager, workspaces, SQLite, in-memory blobs) with the compile, MCP and LSP
 * modules mounted, driven over HTTP / WebSocket by the MCP SDK client and a raw LSP client.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { serve } from "../../core/app";
import { makeCore, until, type TestCore } from "../../../test/helpers";
import { testConfig, tinymistBinary, typstBinary } from "./config";

const haveTypst = typstBinary() !== null;
const haveTinymist = tinymistBinary() !== null;

let core: TestCore;
let server: ReturnType<typeof serve>;
let base: string;

beforeAll(async () => {
  core = await makeCore({ modules: true });
  Object.assign(core.config, { typstBin: testConfig(core.dir).typstBin, tinymistBin: testConfig(core.dir).tinymistBin });
  server = serve(core.app, 0);
  base = `http://localhost:${server.port}`;
});

afterAll(async () => {
  await server.stop(true);
  core.cleanup();
});

async function mcp(): Promise<Client> {
  const client = new Client({ name: "e2e-agent", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
  return client;
}

const text = (res: unknown) => ((res as { content: { type: string; text?: string }[] }).content.find((c) => c.type === "text")?.text ?? "");

describe.skipIf(!haveTypst)("MCP + compile on the real core", () => {
  test("template -> edit -> compile -> render -> PDF over REST, attributed to the agent", async () => {
    const client = await mcp();
    try {
      const created = await client.callTool({ name: "create_project", arguments: { name: "E2E Report", template: "article" } });
      const id = /id (\w{10})/.exec(text(created))![1]!;

      const before = await (await fetch(`${base}/api/projects/${id}/files/main.typ`)).text();
      expect(before.length).toBeGreaterThan(50);
      const marker = before.split("\n").find((l) => l.startsWith("= "))!;

      const edited = await client.callTool({ name: "edit_file", arguments: { project: id, path: "main.typ", edits: [{ oldText: marker, newText: "= Edited by an agent" }] } });
      expect((edited as { isError?: boolean }).isError).toBeFalsy();
      expect(await (await fetch(`${base}/api/projects/${id}/files/main.typ`)).text()).toContain("= Edited by an agent");

      const compiled = await client.callTool({ name: "compile", arguments: { project: id } });
      expect(text(compiled)).toMatch(/^OK: \d+ pages?/);

      const page = await client.callTool({ name: "render_page", arguments: { project: id, page: 1, ppi: 70 } });
      const image = (page as { content: { type: string; data?: string }[] }).content.find((c) => c.type === "image")!;
      expect(Buffer.from(image.data!, "base64").subarray(1, 4).toString()).toBe("PNG");

      // agent writes are visible in the project's last editor
      const summary = (await (await fetch(`${base}/api/projects/${id}`)).json()) as { lastEditor: { name: string; kind: string } };
      expect(summary.lastEditor).toMatchObject({ name: "e2e-agent (agent)", kind: "agent" });

      // breaking the document yields located diagnostics
      await client.callTool({ name: "write_file", arguments: { project: id, path: "main.typ", content: "= A\n#unknownfn(1)\n" } });
      expect(text(await client.callTool({ name: "compile", arguments: { project: id } }))).toContain("error main.typ:2:2: unknown variable: unknownfn");

      // REST: check / export.pdf / pages
      const check = (await (await fetch(`${base}/api/projects/${id}/check`)).json()) as { ok: boolean; diagnostics: { line: number }[] };
      expect(check).toMatchObject({ ok: false });
      expect((await fetch(`${base}/api/projects/${id}/export.pdf`)).status).toBe(422);
      await client.callTool({ name: "write_file", arguments: { project: id, path: "main.typ", content: "= Fine\n" } });
      const pdf = await fetch(`${base}/api/projects/${id}/export.pdf`);
      expect(pdf.headers.get("content-disposition")).toContain('filename="E2E Report.pdf"');
      expect(new Uint8Array(await pdf.arrayBuffer()).subarray(0, 5)).toEqual(new TextEncoder().encode("%PDF-"));
      expect((await fetch(`${base}/api/projects/${id}/pages/1.png?ppi=40`)).headers.get("content-type")).toBe("image/png");

      // uploaded assets are available to the compiler
      const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
      await client.callTool({ name: "upload_asset", arguments: { project: id, path: "img/dot.png", base64: png.toString("base64") } });
      await client.callTool({ name: "write_file", arguments: { project: id, path: "main.typ", content: '#image("img/dot.png", width: 1cm)\n' } });
      expect(text(await client.callTool({ name: "compile", arguments: { project: id } }))).toMatch(/^OK/);

      // concurrency: parallel compiles all succeed
      const results = await Promise.all(Array.from({ length: 6 }, () => client.callTool({ name: "compile", arguments: { project: id } })));
      expect(results.every((r) => text(r).startsWith("OK"))).toBe(true);

      // resources
      const res = await client.readResource({ uri: `typst://${id}/main.typ` });
      expect((res.contents[0] as { text: string }).text).toContain("img/dot.png");
    } finally {
      await client.close();
    }
  }, 60_000);

  test("edits made by a human collaborator are compiled immediately", async () => {
    const client = await mcp();
    try {
      const id = /id (\w{10})/.exec(text(await client.callTool({ name: "create_project", arguments: { name: "Live" } })))![1]!;
      await fetch(`${base}/api/projects/${id}/files/main.typ`, { method: "PUT", body: "#panic(\"from REST\")\n" });
      expect(text(await client.callTool({ name: "compile", arguments: { project: id } }))).toContain("from REST");
    } finally {
      await client.close();
    }
  }, 30_000);
});

describe.skipIf(!haveTinymist)("LSP bridge on the real core", () => {
  test("completion and live updates from the workspace for files the editor has not opened", async () => {
    const created = await core.ctx.store.createProject({ name: "LSP e2e" });
    const id = created.id;
    await core.ctx.store.writeText(id, "main.typ", '#import "lib.typ": greet\n#greet("x")\n');
    await core.ctx.store.writeText(id, "lib.typ", "#let greet(name) = [Hello #name]\n");

    const ws = new WebSocket(`ws://localhost:${server.port}/ws/lsp/${id}`);
    const inbox: any[] = [];
    const waiting = new Map<number, (m: any) => void>();
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      if (m.id !== undefined && !m.method) waiting.get(m.id)?.(m);
      else inbox.push(m);
    };
    await new Promise((r) => (ws.onopen = r));
    let n = 0;
    const request = (method: string, params: unknown) =>
      new Promise<any>((resolve) => {
        const rid = ++n;
        waiting.set(rid, resolve);
        ws.send(JSON.stringify({ jsonrpc: "2.0", id: rid, method, params }));
      });
    const notify = (method: string, params: unknown) => ws.send(JSON.stringify({ jsonrpc: "2.0", method, params }));

    try {
      const init = await request("initialize", { processId: null, rootUri: "file:///project/", capabilities: {} });
      expect(init.result.capabilities.completionProvider).toBeDefined();
      notify("initialized", {});
      const open = '#import "lib.typ": greet\n#greet("x")\n#gre';
      notify("textDocument/didOpen", { textDocument: { uri: "file:///project/main.typ", languageId: "typst", version: 1, text: open } });
      const completion = await request("textDocument/completion", { textDocument: { uri: "file:///project/main.typ" }, position: { line: 2, character: 4 } });
      expect(JSON.stringify(completion.result)).toContain("greet");

      // an agent renames the function in lib.typ (not open in the editor): the unresolved import must show up
      const client = await mcp();
      try {
        await client.callTool({ name: "edit_file", arguments: { project: id, path: "lib.typ", edits: [{ oldText: "greet", newText: "welcome" }] } });
      } finally {
        await client.close();
      }
      await until(
        () => inbox.some((m) => m.method === "textDocument/publishDiagnostics" && m.params.uri === "file:///project/main.typ" && JSON.stringify(m.params.diagnostics).includes("unresolved import")),
        15_000,
      );
    } finally {
      ws.close();
    }
  }, 60_000);
});
