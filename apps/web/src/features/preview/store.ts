import { create } from "zustand";

export type PreviewPhase = "booting" | "idle" | "compiling" | "failed" | "crashed";

interface PreviewState {
  phase: PreviewPhase;
  /** true once at least one artifact has rendered */
  hasDocument: boolean;
  ok: boolean;
  pages: number;
  page: number;
  ms: number | null;
  zoomPercent: number;
  message: string | null;
  /** Why the compiler is busy starting: "fonts" shows a small loading-fonts note. */
  bootReason: "start" | "fonts" | "recover" | null;
  /** How many link jumps can be undone with Back. */
  backDepth: number;
  /** document generation shown by the page view (bumps on every applied artifact) */
  gen: number;
  set(p: Partial<Omit<PreviewState, "set">>): void;
}

export const usePreview = create<PreviewState>((set) => ({
  phase: "booting", hasDocument: false, ok: true, pages: 0, page: 1, ms: null, zoomPercent: 100, message: null, bootReason: null, backDepth: 0, gen: 0,
  // a set that changes nothing must not notify: layout commits report the same page count / zoom again and again
  set: (p) => set((s) => ((Object.keys(p) as (keyof typeof p)[]).every((k) => Object.is(s[k], p[k])) ? s : p)),
}));

/** The live page view, so export/shortcut code can ask for a PNG without owning the DOM. */
export const previewHandle = {
  renderPng: null as null | ((page: number) => Promise<Blob | null>),
  currentPage: () => usePreview.getState().page,
  /** opens presentation mode (set while a preview is mounted) */
  present: null as null | (() => void),
};
