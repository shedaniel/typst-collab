import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { createCompileService } from "../compile/service";
import { createFakeStore } from "../compile/testing/fake-store";
import { testConfig, testFontDir, tinymistBinary } from "../compile/testing/config";
import type { AppContext } from "../context";
import { AppError } from "../core/errors";
import { websocket } from "../core/ws";
import { mount } from "./index";

const haveTinymist = tinymistBinary() !== null;
const dataDir = mkdtempSync(join(tmpdir(), "lsp-test-"));
const store = createFakeStore();
const config = testConfig(dataDir);
const ctx: AppContext = { config, store, compile: createCompileService({ config, store }), identityFromRequest: () => ({ name: "t", icon: "fox", color: "#000" }) };

/** Minimal LSP client speaking the bridge's bare JSON-RPC text frames. */
class TestClient {
  private nextId = 1;
  private waiting = new Map<number, (m: any) => void>();
  readonly notifications: any[] = [];
  readonly serverRequests: any[] = [];
  closed: Promise<{ code: number; reason: string }>;

  private constructor(private ws: WebSocket) {
    this.closed = new Promise((r) => ws.addEventListener("close", (e) => r({ code: e.code, reason: e.reason })));
    ws.addEventListener("message", (e) => {
      const m = JSON.parse(String(e.data));
      if (m.method && m.id !== undefined) {
        this.serverRequests.push(m);
        ws.send(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: null }));
      } else if (m.method) this.notifications.push(m);
      else this.waiting.get(m.id)?.(m);
    });
  }

  static async connect(url: string): Promise<TestClient> {
    const ws = new WebSocket(url);
    await new Promise<void>((res, rej) => {
      ws.addEventListener("open", () => res());
      ws.addEventListener("error", () => rej(new Error("ws error")));
    });
    return new TestClient(ws);
  }

  request(method: string, params: unknown, timeoutMs = 20_000): Promise<any> {
    const id = this.nextId++;
    this.ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`timeout waiting for ${method}`)), timeoutMs);
      this.waiting.set(id, (m) => (clearTimeout(t), resolve(m)));
    });
  }

  notify(method: string, params: unknown) {
    this.ws.send(JSON.stringify({ jsonrpc: "2.0", method, params }));
  }

  async diagnosticsFor(uri: string, pred: (d: any[]) => boolean, timeoutMs = 20_000): Promise<any[]> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const hit = [...this.notifications].reverse().find((n) => n.method === "textDocument/publishDiagnostics" && n.params.uri === uri && pred(n.params.diagnostics));
      if (hit) return hit.params.diagnostics;
      await Bun.sleep(50);
    }
    throw new Error(`no matching diagnostics for ${uri}; got ${JSON.stringify(this.notifications.filter((n) => n.method === "textDocument/publishDiagnostics").map((n) => n.params))}`);
  }

  close() {
    this.ws.close();
  }
}

/** Running tinymist processes (the machine may host other servers' tinymists, so tests compare before/after). */
const tinymistPids = () => new Set(Bun.spawnSync(["pgrep", "-f", `${config.tinymistBin} lsp`]).stdout.toString().split("\n").filter(Boolean).map(Number));
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

let server: ReturnType<typeof Bun.serve>;
let base: string;

beforeAll(async () => {
  const app = new Hono();
  app.onError((e, c) => (e instanceof AppError ? c.json({ error: { code: e.code } }, e.status as 404) : c.text(String(e), 500)));
  await mount(app, ctx);
  server = Bun.serve({ port: 0, fetch: (req, srv) => app.fetch(req, { server: srv }), websocket });
  base = `ws://localhost:${server.port}`;
});

afterAll(() => {
  server.stop(true);
  store.dispose();
  rmSync(dataDir, { recursive: true, force: true });
});

describe("routing", () => {
  test("unknown project is a 404 before upgrade", async () => {
    const res = await fetch(`http://localhost:${server?.port}/ws/lsp/nope`, { headers: { upgrade: "websocket", connection: "upgrade", "sec-websocket-key": "x3JJHMbDL1EzLkh9GBhXDw==", "sec-websocket-version": "13" } });
    expect(res.status).toBe(404);
  });
});

describe.skipIf(!haveTinymist)("tinymist bridge (real tinymist)", () => {
  async function open(files: Record<string, string>) {
    const { id } = await store.createProject({ name: "lsp" });
    for (const [path, text] of Object.entries(files)) await store.writeText(id, path, text);
    const client = await TestClient.connect(`${base}/ws/lsp/${id}`);
    const init = await client.request("initialize", {
      processId: 4242,
      rootUri: "file:///project/",
      capabilities: { textDocument: { publishDiagnostics: {}, hover: { contentFormat: ["markdown"] }, completion: { completionItem: { snippetSupport: true } } }, workspace: { configuration: true } },
    });
    client.notify("initialized", {});
    return { id, client, init };
  }

  const didOpen = (client: TestClient, path: string, text: string) =>
    client.notify("textDocument/didOpen", { textDocument: { uri: `file:///project/${path}`, languageId: "typst", version: 1, text } });

  test("initialize, diagnostics, completion, hover with URI translation", async () => {
    const { id, client, init } = await open({
      "main.typ": '#import "lib.typ": greet\n#greet("x")\n',
      "lib.typ": '#let greet(name) = [Hello #name]\n',
    });
    try {
      expect(init.result.capabilities.completionProvider).toBeDefined();
      expect(init.result.capabilities.hoverProvider).toBeDefined();

      const text = '#import "lib.typ": greet\n#greet("x")\n#unknownthing\n#gre';
      didOpen(client, "main.typ", text);

      const diags = await client.diagnosticsFor("file:///project/main.typ", (d) => d.some((x) => x.message.includes("unknownthing")));
      expect(diags[0].range.start.line).toBe(2);
      expect(JSON.stringify(client.notifications)).not.toContain(tmpdir());

      const completion = await client.request("textDocument/completion", { textDocument: { uri: "file:///project/main.typ" }, position: { line: 3, character: 4 } });
      const items: any[] = completion.result?.items ?? completion.result;
      expect(items.map((i) => i.label)).toContain("greet");

      const hover = await client.request("textDocument/hover", { textDocument: { uri: "file:///project/main.typ" }, position: { line: 1, character: 3 } });
      expect(JSON.stringify(hover.result)).toContain("greet");

      const def = await client.request("textDocument/definition", { textDocument: { uri: "file:///project/main.typ" }, position: { line: 1, character: 3 } });
      const loc = [def.result].flat()[0];
      expect(loc.uri ?? loc.targetUri).toBe("file:///project/lib.typ");

      expect(client.serverRequests.map((r) => r.method)).not.toContain("client/registerCapability");
      expect(id).toBeTruthy();
    } finally {
      client.close();
    }
  }, 60_000);

  test("main file is pinned: errors of the whole project are reported while another file is open", async () => {
    const { client } = await open({
      "main.typ": '#include "chapter.typ"\n#brokenInMain\n',
      "chapter.typ": "Hello\n",
    });
    try {
      didOpen(client, "chapter.typ", "Hello\n");
      const diags = await client.diagnosticsFor("file:///project/main.typ", (d) => d.some((x) => x.message.includes("brokenInMain")));
      expect(diags[0].range.start.line).toBe(1);
    } finally {
      client.close();
    }
  }, 60_000);

  test("changes to files the client has not opened propagate (disk sync + tinymist watcher)", async () => {
    const { id, client } = await open({ "main.typ": '#import "lib.typ": a\n#a\n', "lib.typ": "#let a = 1\n" });
    try {
      didOpen(client, "main.typ", '#import "lib.typ": a\n#a\n');
      await Bun.sleep(1000);
      store.externalWrite(id, "lib.typ", "#let b = 1\n");
      const diags = await client.diagnosticsFor("file:///project/main.typ", (d) => d.some((x) => x.message.includes("unresolved import") || x.message.includes("unknown variable")));
      expect(diags.length).toBeGreaterThan(0);
    } finally {
      client.close();
    }
  }, 60_000);

  test("document symbols and formatting work (typstyle is on by default)", async () => {
    const { client } = await open({ "main.typ": "= Hi\n" });
    try {
      didOpen(client, "main.typ", "= Hi\n#let   x  =  1\n== Sub\n");
      const sym = await client.request("textDocument/documentSymbol", { textDocument: { uri: "file:///project/main.typ" } });
      expect(JSON.stringify(sym.result)).toContain("Sub");
      const fmt = await client.request("textDocument/formatting", { textDocument: { uri: "file:///project/main.typ" }, options: { tabSize: 2, insertSpaces: true } });
      const [edit] = fmt.result as { newText: string; range: { start: { line: number; character: number }; end: { character: number } } }[];
      const line = "#let   x  =  1";
      expect(line.slice(0, edit!.range.start.character) + edit!.newText + line.slice(edit!.range.end.character)).toBe("#let x = 1");
    } finally {
      client.close();
    }
  }, 30_000);

  test("packages are cached on the shared volume and tinymist is killed with the socket", async () => {
    const before = tinymistPids();
    const { client } = await open({ "main.typ": '#import "@preview/oxifmt:0.2.1": strfmt\n#strfmt("{}", 1)\n' });
    try {
      didOpen(client, "main.typ", '#import "@preview/oxifmt:0.2.1": strfmt\n#strfmt("{}", 1)\n');
      const deadline = Date.now() + 30_000;
      const manifest = join(config.packageCacheDir, "typst", "preview", "oxifmt", "0.2.1", "typst.toml");
      while (!existsSync(manifest) && Date.now() < deadline) await Bun.sleep(200);
      expect(existsSync(manifest)).toBe(true);
    } finally {
      client.close();
    }
    const started = [...tinymistPids()].filter((pid) => !before.has(pid));
    expect(started.length).toBeGreaterThan(0);
    await Bun.sleep(2500);
    expect(started.filter(alive)).toEqual([]);
  }, 60_000);

  test.skipIf(!testFontDir())("font pack is visible to tinymist (no 'unknown font family' for pack fonts)", async () => {
    const { client } = await open({ "main.typ": "x\n" });
    try {
      const text = '#set text(font: "New Computer Modern Sans")\nHello\n#text(font: "Definitely Not A Font")[z]\n';
      didOpen(client, "main.typ", text);
      const diags = await client.diagnosticsFor("file:///project/main.typ", (d) => d.some((x) => /unknown font family/.test(x.message)));
      const unknown = diags.filter((x) => /unknown font family/.test(x.message));
      expect([...new Set(unknown.map((x) => x.range.start.line))]).toEqual([2]);
      expect(unknown[0].message).toContain("definitely not a font");
    } finally {
      client.close();
    }
  }, 60_000);

  test("source <-> preview jumps use Typst's own mapping (headless preview task)", async () => {
    const text = "#set page(width: 300pt, height: 200pt, margin: 20pt)\n= Hello world\n\nSome *bold* text here.\n\nAnother paragraph.\n";
    const { client } = await open({ "main.typ": text });
    try {
      didOpen(client, "main.typ", text);
      await client.diagnosticsFor("file:///project/main.typ", () => true).catch(() => []);
      // cursor in line 5 ("Another paragraph.") -> a point on page 1 below the heading
      const cur = await client.request("typstCollab/jumpFromCursor", { uri: "file:///project/main.typ", line: 5, character: 3 });
      expect(cur.result.length).toBeGreaterThan(0);
      const at = cur.result[0];
      expect(at.page).toBe(1);
      expect(at.y).toBeGreaterThan(40);
      // clicking just above that baseline lands in the same line
      const hit = await client.request("typstCollab/jumpFromClick", { page: 1, x: at.x + 8, y: at.y - 3 });
      expect(hit.result).toMatchObject({ uri: "file:///project/main.typ", line: 5 });
      // nothing there: null, quickly
      const miss = await client.request("typstCollab/jumpFromClick", { page: 1, x: 290, y: 190 });
      expect(miss.result).toBeNull();
      expect(client.serverRequests.map((r) => r.method)).not.toContain("window/showDocument");
      expect(client.notifications.map((n) => n.method)).not.toContain("tinymist/documentOutline");
    } finally {
      client.close();
    }
  }, 60_000);

  test("a burst of jump requests does not queue up: superseded ones are answered at once (latest wins)", async () => {
    const text = "#set page(width: 300pt, height: 200pt)\n// a comment: renders nowhere, so every lookup misses\nBody text.\n";
    const { client } = await open({ "main.typ": text });
    try {
      didOpen(client, "main.typ", text);
      await client.request("typstCollab/jumpFromCursor", { uri: "file:///project/main.typ", line: 2, character: 1 }); // starts the preview task
      const t0 = Date.now();
      const burst = Array.from({ length: 30 }, (_, i) => client.request("typstCollab/jumpFromCursor", { uri: "file:///project/main.typ", line: 1, character: 3 + (i % 5) }));
      const answers = await Promise.all(burst);
      // without latest-wins this took 30 x the miss timeout (~27 s): past the browser client's 12 s request timeout,
      // so most answers arrived for requests the client had already dropped ("response for non-existent request")
      expect(Date.now() - t0).toBeLessThan(12_000); // (it failed once at 4 s on a CPU-starved machine; the broken behaviour takes ~27 s)
      expect(answers.every((a) => Array.isArray(a.result))).toBe(true);
    } finally {
      client.close();
    }
  }, 60_000);

  test("a crashing language server closes the socket with a reason", async () => {
    const before = tinymistPids();
    const { client } = await open({ "main.typ": "= x\n" });
    const [pid] = [...tinymistPids()].filter((p) => !before.has(p));
    expect(pid).toBeGreaterThan(0);
    process.kill(pid!, "SIGKILL");
    const closed = await Promise.race([client.closed, Bun.sleep(5000).then(() => null)]);
    expect(closed).toMatchObject({ code: 1011 });
    expect(closed!.reason).toContain("crashed");
  }, 30_000);
});

describe("missing binary", () => {
  test("closes with 1011 when tinymist cannot be spawned", async () => {
    const { id } = await store.createProject({ name: "nobin" });
    const app = new Hono();
    const broken: AppContext = { ...ctx, config: { ...config, tinymistBin: "/nonexistent/tinymist" } };
    await mount(app, broken);
    const srv = Bun.serve({ port: 0, fetch: (req, s) => app.fetch(req, { server: s }), websocket });
    try {
      const client = await TestClient.connect(`ws://localhost:${srv.port}/ws/lsp/${id}`);
      client.notify("initialize", {});
      expect(await client.closed).toMatchObject({ code: 1011, reason: "Language server is not available" });
    } finally {
      srv.stop(true);
    }
  });
});
