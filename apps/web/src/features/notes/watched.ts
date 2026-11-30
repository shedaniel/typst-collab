import { ViewPlugin, type ViewUpdate } from "@codemirror/view";
import type { Extension } from "@codemirror/state";
import { useLsp } from "~/features/editor/lsp/store";
import { pathToUri } from "~/features/editor/lsp/uri";

/**
 * Data files a Typst document reads (`refs.bib`, `*.yml`, `*.json`, `*.csv` …) are no longer opened in the language server as Typst
 * documents, so it learns of edits from the project directory the server keeps in step with the Y.Doc (a ~100 ms debounce) and
 * on its own schedule, which can be many seconds. Tell it when a file has changed, a moment after the last edit, so that citation
 * keys and data the document uses are current when the user goes back to the `.typ` file. Module level on purpose: leaving the tab
 * right after typing must not drop the nudge.
 */
const DELAY_MS = 900;
const timers = new Map<string, ReturnType<typeof setTimeout>>();

export function nudgeLanguageServer(path: string) {
  clearTimeout(timers.get(path));
  timers.set(path, setTimeout(() => {
    timers.delete(path);
    const { client, status } = useLsp.getState();
    if (client && status === "ready") client.notification("workspace/didChangeWatchedFiles", { changes: [{ uri: pathToUri(path), type: 2 }] });
  }, DELAY_MS));
}

export const watchedFileNudge = (path: string): Extension => ViewPlugin.fromClass(class {
  update(u: ViewUpdate) { if (u.docChanged) nudgeLanguageServer(path); }
});
