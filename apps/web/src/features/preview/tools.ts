import { create } from "zustand";
import { persist } from "zustand/middleware";

export type RulerUnit = "pt" | "mm" | "in";

/** Per-browser preferences of the preview's page tools (persisted). */
interface PreviewTools {
  thumbnails: boolean;
  /** editor scroll <-> preview position; off by default */
  syncScroll: boolean;
  /** page boundary + margin guides */
  margins: boolean;
  bleed: boolean;
  baseline: boolean;
  ruler: boolean;
  unit: RulerUnit;
  set<K extends Exclude<keyof PreviewTools, "set" | "toggle">>(key: K, value: PreviewTools[K]): void;
  toggle(key: "thumbnails" | "syncScroll" | "margins" | "bleed" | "baseline" | "ruler"): void;
}

export const usePreviewTools = create<PreviewTools>()(
  persist(
    (set, get) => ({
      thumbnails: false, syncScroll: false, margins: false, bleed: false, baseline: false, ruler: false, unit: "mm",
      set: (key, value) => set({ [key]: value } as Partial<PreviewTools>),
      toggle: (key) => set({ [key]: !get()[key] } as Partial<PreviewTools>),
    }),
    { name: "typst-collab:preview-tools", version: 1 },
  ),
);

export const anyOverlay = (t: Pick<PreviewTools, "margins" | "bleed" | "baseline" | "ruler">) => t.margins || t.bleed || t.baseline || t.ruler;
