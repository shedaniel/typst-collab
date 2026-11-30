import { EditorView } from "@codemirror/view";
import { FONT_EXTENSIONS, IMAGE_EXTENSIONS, extname } from "@typst-collab/shared";
import { toast } from "~/lib/toasts";
import { currentSession } from "~/features/collab/current";
import { useWorkspace } from "~/features/workspace/store";
import { uploadFiles } from "~/features/files/uploads";
import { getAssets, getFiles, getDirs } from "@typst-collab/shared";
import { insertAtCursor } from "./commands";
import { fileKind, type FileKind } from "~/features/notes/kind";
import { markdownDestination, relativePath } from "~/features/notes/links";

const basenameNoExt = (p: string) => (p.slice(p.lastIndexOf("/") + 1)).replace(/\.[^.]+$/, "");
const stamp = () => new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);

/**
 * Paste or drop images into the editor: upload to images/ and insert `#image("…")` (Typst) or `![](images/x.png)` (Markdown, relative to the
 * note). Fonts go to fonts/ (Typst files only). Other kinds of file leave the browser's default alone.
 */
export const mediaDrop = (path: string) => {
  const kind = fileKind(path);
  const accepts = (name: string) => IMAGE_EXTENSIONS.has(extname(name)) || (kind === "typst" && FONT_EXTENSIONS.has(extname(name)));
  return EditorView.domEventHandlers({
    paste(e, view) {
      if (kind !== "typst" && kind !== "markdown") return false;
      const files = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/"));
      if (!files.length) return false;
      e.preventDefault();
      void handle(view, files.map((f) => ({ file: f, name: f.name && f.name !== "image.png" ? f.name : `pasted-${stamp()}.${f.type.split("/")[1]?.replace("jpeg", "jpg") ?? "png"}` })), kind, path);
      return true;
    },
    drop(e, view) {
      if (kind !== "typst" && kind !== "markdown") return false;
      const files = [...(e.dataTransfer?.files ?? [])];
      if (!files.length) return false;
      const usable = files.filter((f) => accepts(f.name));
      if (!usable.length) return false;
      e.preventDefault();
      const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
      if (pos != null) view.dispatch({ selection: { anchor: pos } });
      void handle(view, usable.map((f) => ({ file: f, name: f.name })), kind, path);
      return true;
    },
  });
};

async function handle(view: EditorView, items: { file: File; name: string }[], kind: FileKind, path: string) {
  const session = currentSession.get();
  const projectId = useWorkspace.getState().projectId;
  if (!session || !projectId) { toast.error("Can’t upload right now", "The project isn’t connected yet."); return; }
  const taken = new Set<string>([...getFiles(session.doc).keys(), ...getAssets(session.doc).keys(), ...getDirs(session.doc).keys()]);
  const pending = items.map(({ file, name }) => ({ file, path: FONT_EXTENSIONS.has(extname(name)) ? `fonts/${name}` : `images/${name}` }));
  const written = await uploadFiles(projectId, pending, taken);
  const images = written.filter((p) => IMAGE_EXTENSIONS.has(extname(p)));
  if (images.length) {
    const md = (p: string) => `![${basenameNoExt(p)}](${markdownDestination(relativePath(path, p))})`;
    insertAtCursor(view, images.map((p) => (kind === "markdown" ? md(p) : `#image("${p}")`)).join("\n"));
  }
  else if (written.length) toast.success("Font added", "It is available in the preview in a moment.");
}
