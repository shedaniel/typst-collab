import type * as Y from "yjs";
import { getFiles } from "@typst-collab/shared";
import { editorBridge } from "~/features/editor/bridge";
import { useWorkspace } from "~/features/workspace/store";
import type { ThreadEntry } from "./model";
import { useCommentUi } from "./store";

function lineCol(text: string, pos: number) {
  let line = 1, start = 0;
  for (let i = text.indexOf("\n"); i >= 0 && i < pos; i = text.indexOf("\n", i + 1)) { line++; start = i + 1; }
  return { line, column: pos - start + 1 };
}

/** Open the thread's file, scroll to its anchor and show the thread card. */
export async function revealThread(doc: Y.Doc, t: ThreadEntry) {
  const text = getFiles(doc).get(t.anchor.file)?.toString();
  if (text === undefined) { useWorkspace.getState().open(t.anchor.file); return; }
  const from = Math.min(t.place?.from ?? 0, text.length), to = Math.min(t.place?.to ?? from, text.length);
  const a = lineCol(text, from), b = lineCol(text, to);
  useWorkspace.getState().goto({ path: t.anchor.file, line: a.line, column: a.column, endLine: b.line, endColumn: b.column });
  const view = await editorBridge.whenActive(t.anchor.file);
  if (!view) return;
  requestAnimationFrame(() => useCommentUi.getState().set({ popover: { type: "thread", id: t.id, path: t.anchor.file, pos: from } }));
}
