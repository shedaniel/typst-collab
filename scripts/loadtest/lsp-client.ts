/** Minimal LSP-over-websocket client for the bridge (bare JSON-RPC text frames, root file:///project). */
export class LspClient {
  ws!: WebSocket; private id = 1; private pending = new Map<number, { t: number; res: (v: any) => void }>(); closed = false; closeInfo = ""; notes: any[] = [];
  compileSettledAt = 0;
  constructor(readonly base: string, readonly projectId: string) {}
  open(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(`${this.base.replace(/^http/, "ws")}/ws/lsp/${this.projectId}`);
      const timer = setTimeout(() => reject(new Error("lsp open timeout")), 30_000);
      this.ws.onopen = () => { clearTimeout(timer); resolve(); };
      this.ws.onerror = () => { clearTimeout(timer); reject(new Error("lsp ws error")); };
      this.ws.onclose = (e) => { this.closed = true; this.closeInfo = `${e.code} ${e.reason}`; for (const p of this.pending.values()) p.res({ error: { message: "closed " + this.closeInfo } }); };
      this.ws.onmessage = (ev) => {
        const m = JSON.parse(String(ev.data));
        if (m.id !== undefined && m.method === undefined) { const p = this.pending.get(m.id); if (p) { this.pending.delete(m.id); p.res(m); } }
        else if (m.method === "tinymist/compileStatus" && m.params?.status !== "compiling") this.compileSettledAt = performance.now();
        else if (m.method !== undefined && m.id !== undefined) this.ws.send(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: null })); // answer server->client requests
      };
    });
  }
  request(method: string, params: unknown, timeoutMs = 30_000): Promise<{ ms: number; ok: boolean; result?: any }> {
    const id = this.id++, t = performance.now();
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.pending.delete(id); resolve({ ms: performance.now() - t, ok: false }); }, timeoutMs);
      this.pending.set(id, { t, res: (m) => { clearTimeout(timer); resolve({ ms: performance.now() - t, ok: !m.error, result: m.result }); } });
      this.ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    });
  }
  notify(method: string, params: unknown) { this.ws.send(JSON.stringify({ jsonrpc: "2.0", method, params })); }
  async init(text: string) {
    const t0 = performance.now();
    const r = await this.request("initialize", { processId: null, rootUri: "file:///project", capabilities: { textDocument: { synchronization: { didSave: false } } }, initializationOptions: { semanticTokens: "disable", formatterMode: "typstyle", completion: { triggerOnSnippetPlaceholders: true } } }, 60_000);
    if (!r.ok) return { ok: false, initMs: performance.now() - t0, settleMs: 0 };
    const initMs = performance.now() - t0;
    this.notify("initialized", {});
    this.notify("textDocument/didOpen", { textDocument: { uri: "file:///project/main.typ", languageId: "typst", version: 1, text } });
    const t1 = performance.now();
    while (!this.compileSettledAt && performance.now() - t1 < 20_000) await new Promise((r) => setTimeout(r, 25));
    return { ok: true, initMs, settleMs: this.compileSettledAt ? this.compileSettledAt - t0 : -1 };
  }
  completion(line: number, character: number) { return this.request("textDocument/completion", { textDocument: { uri: "file:///project/main.typ" }, position: { line, character } }, 20_000); }
  hover(line: number, character: number) { return this.request("textDocument/hover", { textDocument: { uri: "file:///project/main.typ" }, position: { line, character } }, 20_000); }
  close() { try { this.ws.close(1000); } catch {} }
}
