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
  bootReason: "start" | "fonts" | null;
  /** How many link jumps can be undone with Back. */
  backDepth: number;
  set(p: Partial<Omit<PreviewState, "set">>): void;
}

export const usePreview = create<PreviewState>((set) => ({
  phase: "booting", hasDocument: false, ok: true, pages: 0, page: 1, ms: null, zoomPercent: 100, message: null, bootReason: null, backDepth: 0,
  set: (p) => set(p),
}));

/** The live page view, so export/shortcut code can ask for a PNG without owning the DOM. */
export const previewHandle = { renderPng: null as null | ((page: number) => Promise<Blob | null>), currentPage: () => usePreview.getState().page };
