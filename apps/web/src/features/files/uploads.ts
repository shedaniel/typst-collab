import { create } from "zustand";
import { MAX_ASSET_BYTES, MAX_TEXT_BYTES, isTextPath, normalizePath, InvalidPathError } from "@typst-collab/shared";
import { api, errorMessage, uploadAsset } from "~/lib/api";
import { canEditNow, noteReadOnly } from "~/features/auth/access";
import { toast } from "~/lib/toasts";
import { formatBytes } from "~/lib/time";
import { refreshUsage, useUsage } from "~/features/auth/usage";
import { uniquePath } from "~/lib/tree";

export interface UploadItem {
  id: number;
  name: string;
  progress: number;
  error?: string;
  done?: boolean;
}

interface UploadState {
  items: UploadItem[];
  patch(id: number, p: Partial<UploadItem>): void;
  clearDone(): void;
}

export const useUploads = create<UploadState>((set) => ({
  items: [],
  patch: (id, p) => set((s) => ({ items: s.items.map((i) => (i.id === id ? { ...i, ...p } : i)) })),
  clearDone: () => set((s) => ({ items: s.items.filter((i) => !i.done) })),
}));

let nextId = 1;

export interface PendingUpload { file: File; path: string }

/** Uploads files into the project: text files become collaborative text, everything else an asset. */
export async function uploadFiles(projectId: string, files: PendingUpload[], taken: Set<string>): Promise<string[]> {
  const written: string[] = [];
  if (!canEditNow()) { noteReadOnly("upload files"); return written; }
  await Promise.all(files.map(async ({ file, path: wanted }) => {
    const id = nextId++;
    let path: string;
    try { path = uniquePath(normalizePath(wanted), taken); }
    catch (e) { toast.error(`Can’t upload “${file.name}”`, e instanceof InvalidPathError ? e.message : errorMessage(e)); return; }
    taken.add(path);
    const textual = isTextPath(path);
    const acct = useUsage.getState().account; // accounts mode: the server's own ceiling (an admin may set it above 100 MB); none mode: the old sanity cap
    const assetCap = acct ? acct.limits.maxUploadBytes ?? Infinity : MAX_ASSET_BYTES;
    if (file.size > (textual ? MAX_TEXT_BYTES : assetCap)) {
      toast.error(`“${file.name}” is too large`, textual ? "Text files are limited to 2 MB." : `Uploads are limited to ${formatBytes(assetCap)} here.`);
      return;
    }
    useUploads.setState((s) => ({ items: [...s.items, { id, name: path, progress: 0 }] }));
    try {
      if (textual) {
        await api.writeFile(projectId, path, await file.text());
        useUploads.getState().patch(id, { progress: 1, done: true });
      } else {
        await uploadAsset(projectId, path, file, (f) => useUploads.getState().patch(id, { progress: f }));
        useUploads.getState().patch(id, { progress: 1, done: true });
      }
      written.push(path);
    } catch (e) {
      useUploads.getState().patch(id, { error: errorMessage(e), done: true });
      toast.error(`Upload failed: ${path}`, errorMessage(e));
    }
  }));
  if (written.length) void refreshUsage();
  setTimeout(() => useUploads.getState().clearDone(), 2500);
  return written;
}
