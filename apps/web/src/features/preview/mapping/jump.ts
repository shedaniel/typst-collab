import { getFiles } from "@typst-collab/shared";
import { currentSession } from "~/features/collab/current";
import { useWorkspace } from "~/features/workspace/store";
import { toast } from "~/lib/toasts";
import { sourceAt, type DocPoint } from "./lspJump";
import { findClicked, lineCol, offsetOf, wordAt, type ClickedText } from "./textMatch";

/** A Cmd/Ctrl-click on the preview: the document point, plus the rendered text under it when there is some. */
export interface PreviewClick extends DocPoint { text: ClickedText | null }

function open(path: string, src: string, from: number, to: number) {
  const a = lineCol(src, from), b = lineCol(src, Math.max(from, to));
  useWorkspace.getState().goto({ path, line: a.line, column: a.column, endLine: b.line, endColumn: b.column });
}

/**
 * Preview -> source. Exact first: Typst's own jump-from-click through the language server, then the clicked word is
 * highlighted. Without the language server (or for text it cannot place) the rendered text is matched against the
 * sources, using its neighbours on the line to pick the right occurrence.
 */
export async function jumpToSource(click: PreviewClick): Promise<void> {
  const s = currentSession.get();
  if (!s) return;
  const files = getFiles(s.doc);
  const exact = await sourceAt(click);
  if (exact) {
    const src = files.get(exact.path)?.toString();
    if (src !== undefined) {
      const at = offsetOf(src, exact.line, exact.character);
      const w = wordAt(src, at);
      open(exact.path, src, w.to > w.from ? w.from : at, w.to);
      return;
    }
  }
  const found = click.text ? matchText(click.text) : "none";
  if (found === "ok") return;
  if (found === "ambiguous") toast.info("Can\u2019t locate this exactly", "This text appears in more than one place in the sources.");
  else toast.info("Couldn\u2019t find this in the sources", click.text ? "It may come from a function, a template or a package." : "Cmd/Ctrl-click on text to jump to it.");
}

/** Text fallback: jumps only when exactly one place in all sources matches the clicked word with its neighbours. */
function matchText(text: ClickedText): "ok" | "ambiguous" | "none" {
  const s = currentSession.get();
  if (!s) return "none";
  const files = getFiles(s.doc);
  const hits: { path: string; src: string; from: number; to: number }[] = [];
  for (const path of files.keys()) {
    if (!/\.typ$/i.test(path)) continue;
    const src = files.get(path)!.toString();
    const hit = findClicked(src, text);
    if (hit === "ambiguous") return "ambiguous";
    if (hit) hits.push({ path, src, ...hit });
  }
  if (hits.length !== 1) return hits.length ? "ambiguous" : "none";
  const h = hits[0]!;
  open(h.path, h.src, h.from, h.to);
  return "ok";
}
