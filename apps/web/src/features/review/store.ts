import { create } from "zustand";

/** Which agent session (baseline version id) the review drawer shows; null = closed. */
export const useReview = create<{ baseline: string | null; open(baseline: string): void; close(): void }>((set) => ({
  baseline: null,
  open: (baseline) => set({ baseline }),
  close: () => set({ baseline: null }),
}));
