import { basename, dirname, normalizePath, tryNormalizePath } from "@typst-collab/shared";
import { api, errorMessage } from "~/lib/api";
import { canEditNow, noteReadOnly, useAccess } from "~/features/auth/access";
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
  if (!canEditNow()) { noteReadOnly("change the files"); return null; }
  const withExt = /\.[a-z0-9]+$/i.test(name) ? name : `${name}.typ`;
  const path = normalizePath(join(parent, withExt.trim()));
  try {
    await api.writeFile(projectId, path, "");
    useWorkspace.getState().open(path);
    return path;
  } catch (e) { toast.error("Couldn’t create the file", errorMessage(e)); return null; }
}

/** A new Markdown note in `parent`: `notes.md`, or the first free `notes-2.md`, `notes-3.md` …. `taken` is every path in the project. */
export async function createNote(projectId: string, parent: string, taken: Set<string>): Promise<string | null> {
  let name = "notes.md";
  for (let i = 2; taken.has(join(parent, name)); i++) name = `notes-${i}.md`;
  return createFile(projectId, parent, name);
}

export async function createFolder(projectId: string, parent: string, name: string) {
  if (!canEditNow()) { noteReadOnly("change the files"); return; }
  try { await api.mkdir(projectId, normalizePath(join(parent, name.trim()))); }
  catch (e) { toast.error("Couldn’t create the folder", errorMessage(e)); }
}

export async function renamePath(projectId: string, from: string, to: string): Promise<boolean> {
  if (!canEditNow()) { noteReadOnly("change the files"); return false; }
  if (from === to) return true;
  try {
    await api.move(projectId, from, to);
    useWorkspace.getState().renamePath(from, to);
    return true;
  } catch (e) { toast.error("Couldn’t rename", errorMessage(e)); return false; }
}

export async function movePath(projectId: string, from: string, intoDir: string): Promise<void> {
  if (!canEditNow()) { noteReadOnly("change the files"); return; }
  const to = join(intoDir, basename(from));
  if (to === from || dirname(from) === intoDir || intoDir === from || intoDir.startsWith(from + "/")) return;
  await renamePath(projectId, from, to);
}

export async function deletePath(projectId: string, path: string, isDir: boolean): Promise<void> {
  if (!canEditNow()) { noteReadOnly("change the files"); return; }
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
  if (!useAccess.getState().canManage) { noteReadOnly("change the main file"); return; }
  try { await api.updateProject(projectId, { mainFile: path }); toast.success(`${basename(path)} is now the main file`); }
  catch (e) { toast.error("Couldn’t change the main file", errorMessage(e)); }
}

/** Delete several paths in one confirmation (the tree's multi-selection). */
export async function deletePaths(projectId: string, paths: string[]): Promise<void> {
  if (!canEditNow()) { noteReadOnly("change the files"); return; }
  if (paths.length === 1) { await deletePath(projectId, paths[0]!, false); return; }
  const ok = await confirmDialog({ title: `Delete ${paths.length} items?`, message: "They are removed for everyone, folders with everything inside. You can restore them from Versions.", confirmLabel: "Delete all", danger: true });
  if (!ok) return;
  const failures: string[] = [];
  for (const p of paths) {
    try { await api.remove(projectId, p); useWorkspace.getState().removePath(p); } catch (e) { failures.push(`${basename(p)}: ${errorMessage(e)}`); }
  }
  if (failures.length) toast.error(`Couldn’t delete ${failures.length} item${failures.length === 1 ? "" : "s"}`, failures[0]);
}

/** Move several paths into a folder; items nested inside another selected item travel with it. */
export async function movePaths(projectId: string, paths: string[], intoDir: string): Promise<void> {
  if (!canEditNow()) { noteReadOnly("change the files"); return; }
  const top = paths.filter((p) => !paths.some((q) => q !== p && p.startsWith(q + "/")));
  for (const p of top) await movePath(projectId, p, intoDir);
}
