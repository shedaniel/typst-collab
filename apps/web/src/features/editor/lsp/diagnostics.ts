import type * as lsp from "vscode-languageserver-protocol";
import type { Diagnostic } from "@typst-collab/shared";
import { ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { LSPPlugin, type LSPClientExtension } from "@codemirror/lsp-client";
import { useProblems } from "~/features/problems/store";
import { useWorkspace } from "~/features/workspace/store";
import { uriToPath } from "./uri";

/** Push local edits to the server quickly (the library default is 500 ms). */
const autoSync = ViewPlugin.fromClass(class {
  timer = 0;
  update(u: ViewUpdate) {
    if (!u.docChanged) return;
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => LSPPlugin.get(u.view)?.client.sync(), 140);
  }
  destroy() { window.clearTimeout(this.timer); }
});

export function toDiagnostic(path: string, d: lsp.Diagnostic): Diagnostic | null {
  const sev = d.severity ?? 1;
  if (sev > 3) return null;
  return {
    file: path,
    line: d.range.start.line + 1, column: d.range.start.character + 1,
    endLine: d.range.end.line + 1, endColumn: d.range.end.character + 1,
    severity: sev === 1 ? "error" : "warning",
    message: typeof d.message === "string" ? d.message : d.message.value,
  };
}

/** Collects tinymist diagnostics for every file into the shared problems store. */
export function diagnosticsExtension(): LSPClientExtension {
  return {
    clientCapabilities: { textDocument: { publishDiagnostics: { versionSupport: false, relatedInformation: false } } },
    notificationHandlers: {
      "textDocument/publishDiagnostics": (_client, params: lsp.PublishDiagnosticsParams) => {
        const path = uriToPath(params.uri);
        if (!path) return true;
        const projectId = useWorkspace.getState().projectId;
        if (!projectId) return true;
        useProblems.getState().setLsp(projectId, path, params.diagnostics.map((d) => toDiagnostic(path, d)).filter((d): d is Diagnostic => !!d));
        return true;
      },
    },
    editorExtension: autoSync,
  };
}
