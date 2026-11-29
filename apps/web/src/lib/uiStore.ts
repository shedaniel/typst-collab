import { create } from "zustand";
import { persist } from "zustand/middleware";

export type Theme = "system" | "light" | "dark";
export type SidebarTab = "files" | "search" | "outline" | "comments" | "bibliography";
export type PanelTab = "problems" | "history";
export type Zoom = "fit" | "page" | number;

interface UiState {
  theme: Theme;
  sidebarWidth: number;
  sidebarOpen: boolean;
  sidebarTab: SidebarTab;
  /** Share of the workspace width given to the preview (0..1). */
  previewShare: number;
  panelOpen: boolean;
  panelHeight: number;
  vim: boolean;
  wrap: boolean;
  fontSize: number;
  zoom: Zoom;
  nightPages: boolean;
  spread: boolean;
  followCursor: boolean;
  formatOnSave: boolean;
  whitespace: boolean;
  rainbow: boolean;
  guides: boolean;
  toolbar: boolean;
  wcComments: boolean;
  wcRaw: boolean;
  wcMath: boolean;
  wcCjk: boolean;
  setTheme(theme: Theme): void;
  set<K extends keyof Omit<UiState, "set" | "setTheme">>(key: K, value: UiState[K]): void;
}

export const useUi = create<UiState>()(
  persist(
    (set) => ({
      theme: "system",
      sidebarWidth: 264,
      sidebarOpen: true,
      sidebarTab: "files",
      previewShare: 0.5,
      panelOpen: false,
      panelHeight: 180,
      vim: false,
      wrap: true,
      fontSize: 14,
      zoom: "fit",
      nightPages: false,
      spread: false,
      followCursor: true,
      formatOnSave: false,
      whitespace: false,
      rainbow: true,
      guides: true,
      toolbar: true,
      wcComments: false,
      wcRaw: false,
      wcMath: false,
      wcCjk: true,
      setTheme: (theme) => set({ theme }),
      set: (key, value) => set({ [key]: value } as Partial<UiState>),
    }),
    { name: "typst-collab:ui", version: 1 },
  ),
);

/** Mirrors the chosen theme onto <html data-theme>; "system" removes the override. */
export function applyTheme(theme: Theme) {
  const root = document.documentElement;
  if (theme === "system") delete root.dataset.theme;
  else root.dataset.theme = theme;
}

export function initTheme() {
  applyTheme(useUi.getState().theme);
  useUi.subscribe((s, prev) => s.theme !== prev.theme && applyTheme(s.theme));
}

export const isDarkNow = () =>
  document.documentElement.dataset.theme === "dark" ||
  (document.documentElement.dataset.theme !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
