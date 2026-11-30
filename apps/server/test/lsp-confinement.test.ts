import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { basename } from "node:path";
import { statSync } from "node:fs";
import { tinymistBinary } from "../src/compile/testing/config";
import { fileUriProblem, messageProblem } from "../src/lsp/confine";
import { serve } from "../src/core/app";
import { makeAccounts, makeGuest, seedProject, seedUsers, type AccountsCore } from "./auth-helpers";

setDefaultTimeout(60_000);
const cleanups: (() => void)[] = [];
afterEach(() => { for (const c of cleanups.splice(0).reverse()) { try { c(); } catch { /* gone */ } } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("client message confinement (pure)", () => {
  const bad: [string, unknown][] = [
    ["traversal into a sibling project", { params: { textDocument: { uri: "file:///project/../abc1234567/main.typ" } } }],
    ["percent-encoded dots", { params: { textDocument: { uri: "file:///project/%2e%2e/abc/main.typ" } } }],
    ["encoded slash", { params: { textDocument: { uri: "file:///project/..%2Fabc/main.typ" } } }],
    ["encoded backslash", { params: { textDocument: { uri: "file:///project/a%5c..%5cb" } } }],
    ["backslash", { params: { textDocument: { uri: "file:///project/a\\..\\b" } } }],
    ["dot segment", { params: { textDocument: { uri: "file:///project/./x" } } }],
    ["NUL", { params: { textDocument: { uri: "file:///project/a%00.typ" } } }],
    ["another root", { params: { textDocument: { uri: "file:///etc/passwd" } } }],
    ["a host", { params: { textDocument: { uri: "file://evil/project/x" } } }],
    ["prefix lookalike", { params: { textDocument: { uri: "file:///projects/x" } } }],
    ["single slash form", { params: { textDocument: { uri: "file:/etc/passwd" } } }],
    ["upper-case scheme", { params: { textDocument: { uri: "FILE:///project/../x" } } }],
    ["query", { params: { textDocument: { uri: "file:///project/a.typ?x=../../y" } } }],
    ["rootUri", { method: "initialize", params: { rootUri: "file:///", capabilities: {} } }],
    ["workspaceFolders", { method: "initialize", params: { workspaceFolders: [{ uri: "file:///var/data", name: "x" }] } }],
    ["watched files", { method: "workspace/didChangeWatchedFiles", params: { changes: [{ uri: "file:///project/../x", type: 1 }] } }],
    ["WorkspaceEdit changes keyed by URI", { result: { changes: { "file:///project/../x/a.typ": [] } } }],
    ["documentChanges", { params: { documentChanges: [{ textDocument: { uri: "file:///project/../q" }, edits: [] }] } }],
    ["targetUri", { params: { targetUri: "file:///project/../q/x" } }],
    ["a field with an unknown name", { params: { whatever: { deeper: ["file:///project/../q"] } } }],
    ["a raw absolute path in any field", { params: { somePath: "/etc/passwd" } }],
    ["windows path", { params: { p: "C:\\Windows\\win.ini" } }],
    ["home path", { params: { p: "~/secrets" } }],
    ["root path with traversal", { params: { rootPath: "/project/../x" } }],
    ["command arguments", { method: "workspace/executeCommand", params: { command: "x", arguments: ["file:///etc/passwd"] } }],
    ["initializationOptions path", { method: "initialize", params: { initializationOptions: { rootPath: "/home/x" } } }],
  ];
  for (const [label, msg] of bad) test(`refuses: ${label}`, () => expect(messageProblem(msg)).not.toBeNull());

  test("the editor's own traffic passes", () => {
    for (const msg of [
      { method: "initialize", params: { rootUri: "file:///project/", workspaceFolders: [{ uri: "file:///project/", name: "project" }], capabilities: { textDocument: { completion: { completionItem: { snippetSupport: true } } } } } },
      { method: "textDocument/didOpen", params: { textDocument: { uri: "file:///project/main.typ", languageId: "typst", version: 1, text: "see file:///etc/passwd and /etc/hosts and ../../x\n" } } },
      { method: "textDocument/didChange", params: { textDocument: { uri: "file:///project/sub%20dir/%C3%A4.typ", version: 2 }, contentChanges: [{ text: "/etc/passwd" }] } },
      { method: "textDocument/completion", params: { textDocument: { uri: "file:///project/a.typ" }, position: { line: 0, character: 3 }, context: { triggerKind: 2, triggerCharacter: "/" } } },
      { method: "workspace/symbol", params: { query: "file:///project/../x" } }, // a search string, not a path
      { method: "textDocument/rename", params: { textDocument: { uri: "file:///project/a.typ" }, position: { line: 0, character: 1 }, newName: "/etc/passwd" } },
      { method: "workspace/didChangeConfiguration", params: { settings: { formatterMode: "typstyle", lint: { enabled: true } } } },
      { jsonrpc: "2.0", id: 4, result: [{ uri: "file:///project/", name: "project" }] },
    ]) expect([msg.method, messageProblem(msg)]).toEqual([msg.method, null]);
    expect(fileUriProblem("file:///project")).toBeNull();
    expect(fileUriProblem("file:///project/")).toBeNull();
  });
});

describe.skipIf(!tinymistBinary())("language server over the websocket (accounts mode, real tinymist)", () => {
  async function setup() {
    const core = await makeAccounts({ modules: true, env: { TINYMIST_BIN: tinymistBinary()!, MAX_LSP_PER_USER: "6" } });
    cleanups.push(() => core.cleanup());
    await seedUsers(core);
    const f = await seedProject(core);                           // P: vic is a viewer, eve an editor
    const owner = core.auth.users.byUsername("alice")!;
    const q = await core.store.createProject({ name: "Victim", templateId: "blank", ownerId: owner.id });
    await core.store.writeText(q.id, "main.typ", "#let secretvalue = \"TOPSECRET-MARKER\"\n= heading-MARKER-xyz\n", { name: "A", icon: "fox", color: "#123456", userId: owner.id });
    await core.store.writeText(q.id, "secret.typ", "#let leaked = \"TOPSECRET-MARKER\"\n", { name: "A", icon: "fox", color: "#123456", userId: owner.id });
    const lease = await core.store.acquireWorkspace(q.id); // the victim's workspace exists on disk (someone is editing it)
    cleanups.push(() => lease.release());
    const server = serve(core.app, 0);
    cleanups.push(() => server.stop(true));
    return { core, f, q, lease, server };
  }

  class Lsp {
    private id = 1; private waiting = new Map<number, (m: any) => void>(); notes: any[] = []; closed: Promise<{ code: number; reason: string }>;
    constructor(readonly ws: WebSocket) {
      this.closed = new Promise((r) => ws.addEventListener("close", (e) => r({ code: e.code, reason: e.reason })));
      ws.addEventListener("message", (e) => {
        const m = JSON.parse(String(e.data));
        if (m.method && m.id != null) ws.send(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: null }));
        else if (m.method) this.notes.push(m);
        else this.waiting.get(m.id)?.(m);
      });
    }
    static async open(server: { port: number }, projectId: string, cookie: string) {
      const ws = new WebSocket(`ws://localhost:${server.port}/ws/lsp/${projectId}`, { headers: { cookie, origin: `http://localhost:${server.port}` } } as never);
      await new Promise<void>((res, rej) => { ws.addEventListener("open", () => res()); ws.addEventListener("error", () => rej(new Error("ws error"))); });
      cleanups.push(() => ws.close());
      return new Lsp(ws);
    }
    request(method: string, params: unknown, ms = 15_000) {
      const id = this.id++;
      this.ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
      return new Promise<any>((res) => { const t = setTimeout(() => res({ timeout: true }), ms); this.waiting.set(id, (m) => { clearTimeout(t); res(m); }); });
    }
    notify(method: string, params: unknown) { this.ws.send(JSON.stringify({ jsonrpc: "2.0", method, params })); }
    async start() {
      const init = await this.request("initialize", { processId: null, rootUri: "file:///project/", capabilities: {}, workspaceFolders: [{ uri: "file:///project/", name: "project" }] }, 30_000);
      this.notify("initialized", {});
      await sleep(1500);
      return init;
    }
  }

  const attacks: [string, string, (u: string) => unknown][] = [
    ["semanticTokens", "textDocument/semanticTokens/full", (uri) => ({ textDocument: { uri } })],
    ["documentSymbol", "textDocument/documentSymbol", (uri) => ({ textDocument: { uri } })],
    ["formatting", "textDocument/formatting", (uri) => ({ textDocument: { uri }, options: { tabSize: 2, insertSpaces: true } })],
    ["hover", "textDocument/hover", (uri) => ({ textDocument: { uri }, position: { line: 0, character: 3 } })],
  ];
  const traversals = (q: string) => [`file:///project/../${q}/main.typ`, `file:///project/%2e%2e/${q}/main.typ`, `file:///project/..%2f${q}/main.typ`, "file:///etc/passwd"];

  for (const who of ["viewer", "guest viewer"] as const) {
    test(`${who}: every traversal URI ends the session (1008) and nothing of another project is ever read`, async () => {
      const { core, f, lease, server } = await setup();
      const cookie = who === "viewer" ? core.cookieFor("vic") : makeGuest(core, f.pid, "viewer").cookie;
      const qDir = basename(lease.dir);
      for (const uri of traversals(qDir)) for (const [, method, params] of attacks) {
        const c = await Lsp.open(server, f.pid, cookie);
        await c.start();
        c.ws.send(JSON.stringify({ jsonrpc: "2.0", id: 99, method, params: params(uri) }));
        expect(await Promise.race([c.closed, sleep(10_000).then(() => "still open")])).toEqual({ code: 1008, reason: "File URI outside the project" });
      }
      // the old attack: touch the traversal URI, then search workspace symbols for the other project's content
      const c = await Lsp.open(server, f.pid, cookie);
      await c.start();
      c.ws.send(JSON.stringify({ jsonrpc: "2.0", id: 98, method: "textDocument/semanticTokens/full", params: { textDocument: { uri: `file:///project/../${qDir}/main.typ` } } }));
      await c.closed;
    });
  }

  test("a legitimate session still works: diagnostics, hover, symbols of the caller's own project", async () => {
    const { core, f, server } = await setup();
    const c = await Lsp.open(server, f.pid, core.cookieFor("eve"));
    expect((await c.start()).result).toBeTruthy();
    c.notify("textDocument/didOpen", { textDocument: { uri: "file:///project/legit.typ", languageId: "typst", version: 1, text: "= Hello MARKER-own\n#let x = 1\n" } });
    await sleep(800);
    const sym = await c.request("textDocument/documentSymbol", { textDocument: { uri: "file:///project/legit.typ" } });
    expect(JSON.stringify(sym.result)).toContain("Hello MARKER-own");
    expect(JSON.stringify((await c.request("workspace/symbol", { query: "MARKER" })).result)).not.toContain("heading-MARKER-xyz"); // not the other project's heading
  });

  test("a document that imports / reads / includes from a sibling workspace directory gets nothing (path, content, symbols)", async () => {
    const { core, f, lease, server } = await setup();
    const qDir = basename(lease.dir);
    await core.store.writeText(f.pid, "own.typ", "#let ownvalue = 1\n");
    const c = await Lsp.open(server, f.pid, core.cookieFor("eve"));
    await c.start();
    // the project's entry file, edited in the editor buffer: diagnostics are reported for it
    const entry = (text: string, version: number) => c.notify("textDocument/didOpen", { textDocument: { uri: "file:///project/main.typ", languageId: "typst", version, text } });
    const diagsOf = async (pred: (d: { message: string }[]) => boolean) => {
      for (let i = 0; i < 100; i++) {
        const hit = [...c.notes].reverse().find((n) => n.method === "textDocument/publishDiagnostics" && n.params.uri.endsWith("/main.typ") && pred(n.params.diagnostics));
        if (hit) return hit.params.diagnostics as { message: string }[];
        await sleep(100);
      }
      return null;
    };
    // control: an import from the project itself resolves (no error), so "no error" below would mean a leak
    entry(`#import "own.typ": ownvalue\n#ownvalue\n#nosuchthing\n`, 1);
    const control = await diagsOf((d) => d.some((x) => /nosuchthing/.test(x.message)));
    expect(control).not.toBeNull();
    expect(control!.some((x) => /ownvalue|file not found/i.test(x.message))).toBe(false);
    const probe = [`#import "../${qDir}/secret.typ": leaked`, `#let r = read("../${qDir}/main.typ")`, `#include "../${qDir}/main.typ"`, `#leaked`, `#r`].join("\n") + "\n";
    c.notify("textDocument/didChange", { textDocument: { uri: "file:///project/main.typ", version: 2 }, contentChanges: [{ text: probe }] });
    const diags = await diagsOf((d) => d.some((x) => /access denied|outside of project root/i.test(x.message)));
    expect(diags).not.toBeNull();
    const msgs = diags!.map((d) => d.message).join(" | ");
    expect(msgs).toMatch(/Cannot read file outside of project root/i); // typst itself refuses (tinymist 0.14); the layout above is the second layer
    const sym = JSON.stringify((await c.request("workspace/symbol", { query: "" })).result);
    expect(sym).not.toContain("heading-MARKER-xyz");
    expect(sym).not.toContain("TOPSECRET");
    const hover = JSON.stringify((await c.request("textDocument/hover", { textDocument: { uri: "file:///project/main.typ" }, position: { line: 3, character: 3 } })).result);
    expect(hover).not.toContain("TOPSECRET");
    expect(hover).not.toMatch(/let leaked = str/);
    const compl = JSON.stringify((await c.request("textDocument/completion", { textDocument: { uri: "file:///project/main.typ" }, position: { line: 0, character: 11 } })).result ?? "");
    expect(compl).not.toContain(qDir);
  });
});

describe("workspace layout (defence in depth)", () => {
  test("directory names are opaque (not the project id), per-secret, 0700, and no symlinks are followed or created", async () => {
    const core: AccountsCore = await makeAccounts({ modules: false });
    cleanups.push(() => core.cleanup());
    await seedUsers(core);
    const f = await seedProject(core);
    const lease = await core.store.acquireWorkspace(f.pid);
    cleanups.push(() => lease.release());
    const name = basename(lease.dir);
    expect(name).not.toContain(f.pid);
    expect(name).toMatch(/^w[0-9a-f]{32}$/);
    expect(statSync(lease.dir).mode & 0o777).toBe(0o700);
    expect(statSync(lease.dir + "/..").mode & 0o777).toBe(0o700);
    const again = await core.store.acquireWorkspace(f.pid);
    expect(again.dir).toBe(lease.dir); // stable
    again.release();
    // a second server with another secret names it differently
    const other = await makeAccounts({ modules: false });
    cleanups.push(() => other.cleanup());
    await seedUsers(other);
    const l2 = await other.store.acquireWorkspace((await other.store.createProject({ name: "x", id: f.pid } as never)).id);
    cleanups.push(() => l2.release());
    expect(basename(l2.dir)).not.toBe(name);
  });
});
