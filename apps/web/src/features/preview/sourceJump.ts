import { getFiles, getMainFile } from "@typst-collab/shared";
import { currentSession } from "~/features/collab/current";
import { useWorkspace } from "~/features/workspace/store";
import { toast } from "~/lib/toasts";

/**
 * Cmd/Ctrl-click in the preview: find the clicked text in the sources. The canvas renderer carries no source map, so this
 * matches the text run (active file first, then the main file, then the rest). Good for prose, ambiguous for repeated words.
 */
export function jumpToRenderedText(text: string) {
  const s = currentSession.get();
  if (!s) return;
  const files = getFiles(s.doc);
  const active = useWorkspace.getState().active;
  const order = [...new Set([active, getMainFile(s.doc), ...files.keys()].filter((p): p is string => !!p && files.has(p)))];
  for (const path of order) {
    const src = files.get(path)!.toString();
    const i = src.indexOf(text);
    if (i < 0) continue;
    const before = src.slice(0, i).split("\n");
    const last = before[before.length - 1]!;
    const lines = text.split("\n");
    useWorkspace.getState().goto({ path, line: before.length, column: last.length + 1, endLine: before.length + lines.length - 1, endColumn: (lines.length > 1 ? 0 : last.length) + lines[lines.length - 1]!.length + 1 });
    return;
  }
  toast.info("Couldn\u2019t find that text in the sources", "It may come from a function or a package.");
}
