import { basename, dirname, normalizePath, tryNormalizePath } from "@typst-collab/shared";
import { api, errorMessage } from "~/lib/api";
import { toast } from "~/lib/toasts";
import { confirmDialog } from "~/ui/confirm";
import { useWorkspace } from "~/features/workspace/store";

const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);

/** Validate a user-typed relative name; returns a message when invalid. */
export function validateName(name: string, siblings: Set<string>, parent: string, current?: string): string | null {
  const t = name.trim();
  if (!t) return "Name can’t be empty";
  if (t.includes("\\")) return "Backslashes aren’t allowed";
  const full = tryNormalizePath(join(parent, t));
  if (!full) return "That name has characters that can’t be used in a path";
  if (full !== current && siblings.has(full)) return `“${t}” already exists here`;
  return null;
}

export async function createFile(projectId: string, parent: string, name: string): Promise<string | null> {
  const withExt = /\.[a-z0-9]+$/i.test(name) ? name : `${name}.typ`;
  const path = normalizePath(join(parent, withExt.trim()));
  try {
    await api.writeFile(projectId, path, "");
    useWorkspace.getState().open(path);
    return path;
  } catch (e) { toast.error("Couldn’t create the file", errorMessage(e)); return null; }
}

export async function createFolder(projectId: string, parent: string, name: string) {
  try { await api.mkdir(projectId, normalizePath(join(parent, name.trim()))); }
  catch (e) { toast.error("Couldn’t create the folder", errorMessage(e)); }
}

export async function renamePath(projectId: string, from: string, to: string): Promise<boolean> {
  if (from === to) return true;
  try {
    await api.move(projectId, from, to);
    useWorkspace.getState().renamePath(from, to);
    return true;
  } catch (e) { toast.error("Couldn’t rename", errorMessage(e)); return false; }
}

export async function movePath(projectId: string, from: string, intoDir: string): Promise<void> {
  const to = join(intoDir, basename(from));
  if (to === from || dirname(from) === intoDir || intoDir === from || intoDir.startsWith(from + "/")) return;
  await renamePath(projectId, from, to);
}

export async function deletePath(projectId: string, path: string, isDir: boolean): Promise<void> {
  const ok = await confirmDialog({
    title: `Delete ${isDir ? "folder" : "file"} “${basename(path)}”?`,
    message: isDir ? "Everything inside it is removed for everyone. You can restore it from Versions." : "It is removed for everyone. You can restore it from Versions.",
    confirmLabel: "Delete", danger: true,
  });
  if (!ok) return;
  try {
    await api.remove(projectId, path);
    useWorkspace.getState().removePath(path);
  } catch (e) { toast.error("Couldn’t delete", errorMessage(e)); }
}

export async function setMainFile(projectId: string, path: string) {
  try { await api.updateProject(projectId, { mainFile: path }); toast.success(`${basename(path)} is now the main file`); }
  catch (e) { toast.error("Couldn’t change the main file", errorMessage(e)); }
}
