import { create } from "zustand";
import { editorPositions } from "~/features/editor/viewPositions";
import { previewTabPositions } from "~/features/preview/previewPositions";

export interface JumpTarget {
  path: string;
  line: number;   // 1-based
  column: number; // 1-based
  endLine?: number;
  endColumn?: number;
  /** Move the view without taking focus or flashing (used when following someone). */
  silent?: boolean;
}

interface WorkspaceState {
  projectId: string | null;
  tabs: string[];
  active: string | null;
  /** Monotonic request to move the editor cursor; consumed by the editor pane. */
  jump: (JumpTarget & { seq: number }) | null;
  /** Folder paths that are collapsed in the tree. */
  collapsed: Set<string>;
  quickOpen: "files" | "commands" | "symbols" | null;
  versionsOpen: boolean;
  connectOpen: boolean;
  shareOpen: boolean;
  settingsOpen: boolean;
  shortcutsOpen: boolean;
  keybindingsOpen: boolean;
  setKeybindingsOpen(v: boolean): void;
  /** Most recently activated files, newest first. */
  recent: string[];
  /** Tab shown in italics: replaced by the next single-click open until pinned. */
  previewTab: string | null;
  /** Collaborator we are following (awareness client id). */
  following: number | null;

  enter(projectId: string): void;
  open(path: string, opts?: { pin?: boolean }): void;
  pin(path: string): void;
  moveTab(from: string, to: string): void;
  follow(clientId: number | null): void;
  setShortcutsOpen(v: boolean): void;
  close(path: string): void;
  closeOthers(path: string): void;
  renamePath(from: string, to: string): void;
  removePath(path: string): void;
  reconcile(existing: Set<string>): void;
  goto(t: JumpTarget): void;
  toggleDir(path: string): void;
  setQuickOpen(m: WorkspaceState["quickOpen"]): void;
  setVersionsOpen(v: boolean): void;
  setConnectOpen(v: boolean): void;
  setShareOpen(v: boolean): void;
  setSettingsOpen(v: boolean): void;
}

const tabsKey = (id: string) => `typst-collab:tabs:${id}`;
let seq = 0;

function loadTabs(id: string): { tabs: string[]; active: string | null } {
  try {
    const v = JSON.parse(localStorage.getItem(tabsKey(id)) ?? "null") as { tabs?: string[]; active?: string | null } | null;
    if (v && Array.isArray(v.tabs)) return { tabs: v.tabs.filter((t) => typeof t === "string"), active: v.active ?? null };
  } catch { /* ignore corrupt storage */ }
  return { tabs: [], active: null };
}

function saveTabs(s: Pick<WorkspaceState, "projectId" | "tabs" | "active">) {
  if (!s.projectId) return;
  try { localStorage.setItem(tabsKey(s.projectId), JSON.stringify({ tabs: s.tabs, active: s.active })); } catch { /* quota or private mode */ }
}

const under = (p: string, dir: string) => p === dir || p.startsWith(dir + "/");

export const useWorkspace = create<WorkspaceState>((set, get) => {
  const commit = (patch: Partial<WorkspaceState>) => {
    set(patch);
    saveTabs(get());
  };
  return {
    projectId: null, tabs: [], active: null, jump: null, collapsed: new Set(), quickOpen: null, versionsOpen: false, connectOpen: false, shareOpen: false, settingsOpen: false, shortcutsOpen: false, keybindingsOpen: false,
    setKeybindingsOpen: (keybindingsOpen) => set({ keybindingsOpen }), recent: [], previewTab: null, following: null,
    enter(projectId) {
      if (get().projectId === projectId) return;
      set({ projectId, ...loadTabs(projectId), jump: null, collapsed: new Set(), recent: [], previewTab: null, following: null });
    },
    open(path, opts) {
      const { tabs, previewTab, recent } = get();
      const nextRecent = [path, ...recent.filter((r) => r !== path)].slice(0, 20);
      if (tabs.includes(path)) {
        commit({ active: path, recent: nextRecent, previewTab: opts?.pin && previewTab === path ? null : previewTab });
        return;
      }
      // a single-click open reuses the previous preview tab, like a peek
      const base = !opts?.pin && previewTab && tabs.includes(previewTab) ? tabs.map((t) => (t === previewTab ? path : t)) : [...tabs, path];
      commit({ tabs: base, active: path, recent: nextRecent, previewTab: opts?.pin ? previewTab : path });
    },
    pin(path) { if (get().previewTab === path) commit({ previewTab: null }); },
    moveTab(from, to) {
      const tabs = [...get().tabs];
      const a = tabs.indexOf(from), b = tabs.indexOf(to);
      if (a < 0 || b < 0 || a === b) return;
      tabs.splice(a, 1);
      tabs.splice(b, 0, from);
      commit({ tabs });
    },
    follow: (following) => set({ following }),
    setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),
    close(path) {
      const { tabs, active } = get();
      const i = tabs.indexOf(path);
      if (i < 0) return;
      const next = tabs.filter((t) => t !== path);
      commit({ tabs: next, active: active === path ? next[Math.min(i, next.length - 1)] ?? null : active });
    },
    closeOthers(path) { commit({ tabs: [path], active: path }); },
    renamePath(from, to) {
      const map = (p: string) => (under(p, from) ? to + p.slice(from.length) : p);
      const { tabs, active, projectId } = get();
      if (projectId) { editorPositions.rename(projectId, from, to); previewTabPositions.rename(projectId, from, to); } // saved positions move with the file
      commit({ tabs: tabs.map(map), active: active ? map(active) : null });
    },
    removePath(path) {
      const { tabs, active, projectId } = get();
      if (projectId) { editorPositions.removeUnder(projectId, path); previewTabPositions.removeUnder(projectId, path); }
      const next = tabs.filter((t) => !under(t, path));
      commit({ tabs: next, active: active && under(active, path) ? next[next.length - 1] ?? null : active });
    },
    reconcile(existing) {
      const { tabs, active, projectId } = get();
      if (projectId) { const keep = (p: string) => existing.has(p); editorPositions.prune(projectId, keep); previewTabPositions.prune(projectId, keep); }
      const next = tabs.filter((t) => existing.has(t));
      if (next.length === tabs.length && (!active || existing.has(active))) return;
      commit({ tabs: next, active: active && existing.has(active) ? active : next[next.length - 1] ?? null });
    },
    goto(t) {
      const { tabs, recent, previewTab } = get();
      const pinned = tabs.includes(t.path) ? previewTab : previewTab === t.path ? null : previewTab;
      commit({ tabs: tabs.includes(t.path) ? tabs : [...tabs, t.path], active: t.path, recent: [t.path, ...recent.filter((r) => r !== t.path)].slice(0, 20), previewTab: pinned, jump: { ...t, seq: ++seq } });
    },
    toggleDir(path) {
      const next = new Set(get().collapsed);
      if (!next.delete(path)) next.add(path);
      set({ collapsed: next });
    },
    setQuickOpen: (quickOpen) => set({ quickOpen }),
    setVersionsOpen: (versionsOpen) => set({ versionsOpen }),
    setConnectOpen: (connectOpen) => set({ connectOpen }),
    setShareOpen: (shareOpen) => set({ shareOpen }),
    setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  };
});
