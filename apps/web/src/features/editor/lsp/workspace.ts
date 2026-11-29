import type { ChangeSet, Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { LSPPlugin, Workspace, type WorkspaceFile } from "@codemirror/lsp-client";
import { useWorkspace } from "~/features/workspace/store";
import { editorBridge } from "../bridge";
import { uriToPath } from "./uri";
import { useProblems } from "~/features/problems/store";

class OpenFile implements WorkspaceFile {
  constructor(readonly uri: string, readonly languageId: string, public version: number, public doc: Text, readonly view: EditorView) {}
  getView() { return this.view; }
}

/**
 * One editor view, many documents: only the document on screen is "open" for the language server.
 * Everything the server does not know about is read from disk by the bridge, which mirrors the Y.Doc.
 */
export class ProjectWorkspace extends Workspace {
  files: OpenFile[] = [];
  private versions: Record<string, number> = Object.create(null);

  private nextVersion(uri: string) { return (this.versions[uri] = (this.versions[uri] ?? -1) + 1); }

  syncFiles() {
    const out: { file: OpenFile; prevDoc: Text; changes: ChangeSet }[] = [];
    for (const file of this.files) {
      const plugin = LSPPlugin.get(file.view);
      if (!plugin) continue;
      const changes = plugin.unsyncedChanges;
      if (changes.empty) continue;
      out.push({ file, prevDoc: file.doc, changes });
      file.doc = file.view.state.doc;
      file.version = this.nextVersion(file.uri);
      plugin.clear();
    }
    return out;
  }

  openFile(uri: string, languageId: string, view: EditorView) {
    this.files = this.files.filter((f) => f.uri !== uri);
    const file = new OpenFile(uri, languageId, this.nextVersion(uri), view.state.doc, view);
    this.files.push(file);
    this.client.didOpen(file);
  }

  closeFile(uri: string, view: EditorView) {
    const file = this.files.find((f) => f.uri === uri);
    // A newer view may already have re-opened this URI (tab switch back and forth).
    if (!file || file.view !== view) return;
    this.files = this.files.filter((f) => f !== file);
    this.client.didClose(uri);
    // the server may or may not clear its diagnostics when a document closes; the editor mirror re-reads the store
    const projectId = useWorkspace.getState().projectId;
    const path = uriToPath(uri);
    if (projectId && path) useProblems.getState().setLsp(projectId, path, []);
  }

  async displayFile(uri: string): Promise<EditorView | null> {
    const path = uriToPath(uri);
    if (!path) return null;
    useWorkspace.getState().open(path);
    return editorBridge.whenActive(path);
  }
}
