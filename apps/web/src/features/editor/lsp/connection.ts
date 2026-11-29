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
      workspace: (c) => new ProjectWorkspace(c),
      initializationOptions: { semanticTokens: "disable", formatterMode: "typstyle", completion: { triggerOnSnippetPlaceholders: true } },
      extensions: ext,
    });
    useLsp.getState().set({ client: this.client });
  }

  start() {
    this.stopped = false;
    this.open();
  }

  stop() {
    this.stopped = true;
    window.clearTimeout(this.timer);
    this.ws?.close();
    this.ws = null;
    this.client.disconnect();
    useProblems.getState().clearLsp(this.projectId);
    useLsp.getState().set({ status: "idle", client: null, outline: [], serverName: null });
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
          useLsp.getState().set({ serverName: this.client.serverCapabilities ? "tinymist" : null });
          this.setStatus("ready");
        },
        () => ws.close(),
      );
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (opened) this.client.disconnect();
      useProblems.getState().clearLsp(this.projectId);
      if (this.stopped) return;
      const delay = BACKOFF[Math.min(this.attempt++, BACKOFF.length - 1)]!;
      this.setStatus(this.everReady ? "reconnecting" : this.attempt >= 3 ? "unavailable" : "connecting");
      this.timer = window.setTimeout(() => this.open(), delay);
    };
    ws.onerror = () => ws.close();
  }
}
