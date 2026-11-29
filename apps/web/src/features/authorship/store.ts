import { create } from "zustand";
import { persist } from "zustand/middleware";

/** "Show authorship" toggle (per browser). */
export const useAuthorship = create<{ enabled: boolean; toggle(): void; set(v: boolean): void }>()(
  persist((set) => ({ enabled: false, toggle: () => set((s) => ({ enabled: !s.enabled })), set: (enabled) => set({ enabled }) }), { name: "typst-collab:authorship", version: 1 }),
);
