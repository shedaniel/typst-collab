import { sanitizeHtml } from "~/lib/sanitize";
import { LSPClient, type LSPClientExtension, type Transport } from "@codemirror/lsp-client";
import type { Extension } from "@codemirror/state";
import { useLsp } from "./store";
import { ProjectWorkspace } from "./workspace";
import { ROOT_URI } from "./uri";
import { diagnosticsExtension } from "./diagnostics";
import { useProblems } from "~/features/problems/store";

const BACKOFF = [400, 1000, 2000, 4000, 8000, 15000];

/** Owns the websocket to tinymist and the LSPClient; reconnects with backoff and re-opens documents. */
export class LspConnection {
  readonly client: LSPClient;
  private ws: WebSocket | null = null;
  private attempt = 0;
  private timer = 0;
  private stopped = false;
  private everReady = false;

  constructor(private readonly projectId: string) {
    const ext: (Extension | LSPClientExtension)[] = [
      diagnosticsExtension(),
      {
        clientCapabilities: {
          textDocument: {
            documentSymbol: { hierarchicalDocumentSymbolSupport: true },
            codeAction: { codeActionLiteralSupport: { codeActionKind: { valueSet: ["quickfix", "refactor", "source"] } } },
            synchronization: { didSave: false },
          },
          workspace: { workspaceEdit: { documentChanges: false } },
        },
      },
    ];
    this.client = new LSPClient({
      rootUri: ROOT_URI,
      timeout: 12_000,
      // hover and completion documentation is rendered markdown from the language server: never trusted as HTML
      sanitizeHTML: sanitizeHtml,
      workspace: (c) => new ProjectWorkspace(c),
      initializationOptions: { semanticTokens: "disable", formatterMode: "typstyle", completion: { triggerOnSnippetPlaceholders: true } },
      extensions: ext,
    });
    useLsp.getState().set({ client: this.client });
  }

  /** The "Retry" button: try the language server again now (after a 1013 "server busy"). */
  retryNow() {
    window.clearTimeout(this.timer);
    this.attempt = 0;
    useLsp.getState().set({ busy: false, capped: false });
    this.ws?.close();
    this.ws = null;
    this.open();
  }

  start() {
    this.stopped = false;
    useLsp.getState().set({ retry: () => this.retryNow() });
    this.open();
  }

  stop() {
    this.stopped = true;
    window.clearTimeout(this.timer);
    this.ws?.close();
    this.ws = null;
    this.client.disconnect();
    useProblems.getState().clearLsp(this.projectId);
    useLsp.getState().set({ status: "idle", capped: false, busy: false, retry: null, client: null, outline: [], serverName: null });
  }

  private setStatus(status: "connecting" | "ready" | "reconnecting" | "unavailable") {
    useLsp.getState().set({ status });
  }

  private open() {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/ws/lsp/${this.projectId}`);
    this.ws = ws;
    this.setStatus(this.everReady ? "reconnecting" : this.attempt >= 2 ? "unavailable" : "connecting");
    let opened = false;

    ws.onopen = () => {
      opened = true;
      const handlers = new Set<(m: string) => void>();
      ws.onmessage = (e) => { if (typeof e.data === "string") handlers.forEach((h) => h(e.data as string)); };
      const transport: Transport = {
        send: (m) => ws.send(m),
        subscribe: (h) => handlers.add(h),
        unsubscribe: (h) => handlers.delete(h),
      };
      this.client.connect(transport);
      this.client.initializing.then(
        () => {
          if (this.ws !== ws) return;
          this.attempt = 0;
          this.everReady = true;
          useLsp.getState().set({ capped: false, busy: false });
          useLsp.getState().set({ serverName: this.client.serverCapabilities ? "tinymist" : null });
          this.setStatus("ready");
        },
        () => ws.close(),
      );
    };

    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      // 4429: the account has as many language-server sessions as the server allows. Say so and try again late, not in a tight loop.
      if (ev.code === 4429) { useLsp.getState().set({ capped: true }); this.attempt = Math.max(this.attempt, BACKOFF.length); }
      // 1013: the server as a whole has no language-server slot left. Say so and retry later with a growing wait (the button retries at once).
      else if (ev.code === 1013) { useLsp.getState().set({ busy: true }); this.attempt = Math.min(this.attempt + 1, BACKOFF.length); }
      this.ws = null;
      if (opened) this.client.disconnect();
      useProblems.getState().clearLsp(this.projectId);
      if (this.stopped) return;
      const delay = ev.code === 4429 ? 30_000 : ev.code === 1013 ? Math.min(60_000, 10_000 * 2 ** Math.max(0, this.attempt - 1)) : BACKOFF[Math.min(this.attempt++, BACKOFF.length - 1)]!;
      this.setStatus(ev.code === 4429 || ev.code === 1013 ? "unavailable" : this.everReady ? "reconnecting" : this.attempt >= 3 ? "unavailable" : "connecting");
      this.timer = window.setTimeout(() => this.open(), delay);
    };
    ws.onerror = () => ws.close();
  }
}
