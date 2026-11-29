import { create } from "zustand";

/** Recently used and favourite palette entries (per browser). */
const RECENT_KEY = "typst-collab:math-recent";
const FAV_KEY = "typst-collab:math-favourites";
const MAX_RECENT = 32;

const load = (k: string): string[] => {
  try { const v = JSON.parse(localStorage.getItem(k) ?? "[]") as unknown; return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []; } catch { return []; }
};
const save = (k: string, v: string[]) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } };

export type PaletteAnchor = { el: HTMLElement } | { x: number; y: number };

interface PaletteState {
  open: boolean;
  anchor: PaletteAnchor | null;
  /** category or "recent" / "favourites" to show first */
  initial: string | null;
  recent: string[];
  favourites: string[];
  show(anchor: PaletteAnchor | null, initial?: string | null): void;
  hide(): void;
  used(id: string): void;
  toggleFavourite(id: string): void;
}

export const usePalette = create<PaletteState>((set, get) => ({
  open: false, anchor: null, initial: null, recent: load(RECENT_KEY), favourites: load(FAV_KEY),
  show: (anchor, initial = null) => set({ open: true, anchor, initial }),
  hide: () => set({ open: false }),
  used(id) {
    const recent = [id, ...get().recent.filter((r) => r !== id)].slice(0, MAX_RECENT);
    save(RECENT_KEY, recent);
    set({ recent });
  },
  toggleFavourite(id) {
    const f = get().favourites;
    const favourites = f.includes(id) ? f.filter((x) => x !== id) : [...f, id];
    save(FAV_KEY, favourites);
    set({ favourites });
  },
}));
