import { create } from "zustand";
import { basename } from "@typst-collab/shared";
import type { TreeEntry } from "@typst-collab/shared";
import { api, errorMessage, uploadAsset } from "~/lib/api";
import { toast } from "~/lib/toasts";

/**
 * Assets whose bytes are gone from storage (the tree entry exists, the blob does not). Two sources agree here:
 * the compile worker (a fetch failed) and the server's tree (`missing: true`).
 */
interface MissingState {
  projectId: string | null;
  compiled: Set<string>;
  server: Set<string>;
  /** Paths whose re-upload is in flight, so the UI can say so. */
  busy: Set<string>;
  enter(projectId: string | null): void;
  setCompiled(projectId: string, paths: string[]): void;
  setServer(projectId: string, paths: string[]): void;
  clear(path: string): void;
  setBusy(path: string, on: boolean): void;
}

const same = (a: Set<string>, b: string[]) => a.size === b.length && b.every((p) => a.has(p));

export const useMissingAssets = create<MissingState>((set, get) => ({
  projectId: null,
  compiled: new Set(),
  server: new Set(),
  busy: new Set(),
  enter: (projectId) => set({ projectId, compiled: new Set(), server: new Set(), busy: new Set() }),
  setCompiled: (projectId, paths) => { const s = get(); if (s.projectId === projectId && !same(s.compiled, paths)) set({ compiled: new Set(paths) }); },
  setServer: (projectId, paths) => { const s = get(); if (s.projectId === projectId && !same(s.server, paths)) set({ server: new Set(paths) }); },
  clear: (path) => set((s) => {
    const compiled = new Set(s.compiled), server = new Set(s.server);
    compiled.delete(path); server.delete(path);
    return { compiled, server };
  }),
  setBusy: (path, on) => set((s) => { const busy = new Set(s.busy); if (on) busy.add(path); else busy.delete(path); return { busy }; }),
}));

export const useIsMissing = (path: string) => useMissingAssets((s) => s.compiled.has(path) || s.server.has(path));

/** Asks the server which assets lost their content (entries carry `missing: true`). Quiet when it does not say. */
export function refreshMissingFromServer(projectId: string) {
  void api.tree(projectId).then((entries) => {
    useMissingAssets.getState().setServer(projectId, (entries as Array<TreeEntry & { missing?: boolean }>).filter((e) => e.type === "asset" && e.missing).map((e) => e.path));
  }).catch(() => undefined);
}

/** Opens a file picker and uploads the chosen file to exactly `path`, replacing whatever (or nothing) is stored there. */
export function reuploadAsset(projectId: string, path: string): void {
  const input = document.createElement("input");
  input.type = "file";
  const ext = path.includes(".") ? path.slice(path.lastIndexOf(".")) : "";
  if (ext) input.accept = ext;
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    const st = useMissingAssets.getState();
    st.setBusy(path, true);
    try {
      await uploadAsset(projectId, path, file);
      useMissingAssets.getState().clear(path);
      toast.success(`Restored ${basename(path)}`, "The preview will refresh.");
    } catch (e) {
      toast.error(`Couldn’t re-upload ${basename(path)}`, errorMessage(e));
    } finally {
      useMissingAssets.getState().setBusy(path, false);
    }
  };
  input.click();
}
