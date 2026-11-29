import { getFiles, getMainFile } from "@typst-collab/shared";
import type { CollabSession } from "~/features/collab/session";
import { editorBridge } from "~/features/editor/bridge";
import { useEditorStatus } from "~/features/editor/status";
import { useWorkspace } from "~/features/workspace/store";
import { api } from "~/lib/api";
import { toast } from "~/lib/toasts";
import { sortForApply, type TextEdit } from "./bibtex";
import { citationSource } from "./usage";

/**
 * Applies edits to one project text file. The active editor document goes through CodeMirror (so the edit is part of
 * that editor's undo history); other files are edited on their Y.Text in one transaction.
 */
export function editFile(session: CollabSession, path: string, edits: TextEdit[], origin = "bibliography") {
  if (!edits.length) return;
  const view = editorBridge.view;
  if (view && editorBridge.path === path) {
    view.dispatch({ changes: edits.map((e) => ({ from: e.from, to: e.to, insert: e.insert })), userEvent: "input.bibliography" });
    return;
  }
  const yt = getFiles(session.doc).get(path);
  if (!yt) throw new Error(`${path} no longer exists`);
  session.doc.transact(() => {
    for (const e of sortForApply(edits)) {
      if (e.to > e.from) yt.delete(e.from, e.to - e.from);
      if (e.insert) yt.insert(e.from, e.insert);
    }
  }, origin);
}

/** Edits across several files, non-active ones in a single Y transaction. */
export function editFiles(session: CollabSession, byPath: Map<string, TextEdit[]>) {
  const active = editorBridge.view ? editorBridge.path : null;
  session.doc.transact(() => {
    for (const [path, edits] of byPath) if (path !== active) editFile(session, path, edits);
  }, "bibliography");
  if (active && byPath.has(active)) editFile(session, active, byPath.get(active)!);
}

export const textOf = (session: CollabSession, path: string) => getFiles(session.doc).get(path)?.toString() ?? null;

/** Creates a new text file through the server (like the file tree does) and waits until it shows up in the Y.Doc. */
export async function createTextFile(session: CollabSession, projectId: string, path: string, content: string): Promise<void> {
  await api.writeFile(projectId, path, content);
  const files = getFiles(session.doc);
  if (files.has(path)) return;
  await new Promise<void>((resolve) => {
    const check = () => { if (files.has(path)) { files.unobserve(check); clearTimeout(t); resolve(); } };
    const t = setTimeout(() => { files.unobserve(check); resolve(); }, 4000);
    files.observe(check);
  });
}

/** Insert a citation for `key` at the editor caret, in the syntax that fits the caret's mode. */
export function insertCitation(key: string, form: "ref" | "cite" = "ref"): boolean {
  const view = editorBridge.view;
  const path = editorBridge.path;
  if (!view || !path) { toast.info("Open a Typst file first", "Citations are inserted at the cursor of the editor."); return false; }
  if (!/\.typ$/i.test(path)) { toast.info("Citations go into .typ files", `The editor is showing ${path}.`); return false; }
  const mode = useEditorStatus.getState().format.mode;
  let text = citationSource(key, mode, form);
  const { from, to } = view.state.selection.main;
  const before = view.state.sliceDoc(Math.max(0, from - 1), from);
  const after = view.state.sliceDoc(to, to + 1);
  if (mode !== "code" && /[\p{L}\p{N}]/u.test(before)) text = ` ${text}`;
  // `@key` would swallow a following letter, digit, `-`, `_` or `:`
  if (mode !== "code" && /[\p{L}\p{N}_\-:]/u.test(after)) text += " ";
  view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length }, userEvent: "input.cite", scrollIntoView: true });
  view.focus();
  return true;
}

export function jumpTo(path: string, line: number, column = 1) {
  useWorkspace.getState().goto({ path, line, column });
}

/** Appends `#bibliography("<bibPath>")` to the main file. */
export function addBibliographyCall(session: CollabSession, bibPath: string) {
  const main = getMainFile(session.doc);
  const src = textOf(session, main);
  if (src == null) { toast.error("No main file", `Set a main file, then add #bibliography("${bibPath}") to it.`); return; }
  // paths in Typst are relative to the file; a leading "/" makes them relative to the project root
  const target = main.includes("/") ? `/${bibPath}` : bibPath;
  const call = `#bibliography("${target.replace(/"/g, '\\"')}")`;
  const trimmed = src.replace(/\s+$/, "");
  editFile(session, main, [{ from: trimmed.length, to: src.length, insert: `${trimmed.length ? "\n\n" : ""}${call}\n` }]);
  toast.success("Bibliography added", `${call} is now at the end of ${main}.`);
}
