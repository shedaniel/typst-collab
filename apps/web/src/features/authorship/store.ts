import { create } from "zustand";
import { persist } from "zustand/middleware";

interface AuthorshipState {
  /** "Show authorship" toggle (per browser). */
  enabled: boolean;
  /** Tint text written by people / by agents (the legend's two toggles). */
  showPeople: boolean;
  showAgents: boolean;
  toggle(): void;
  set(v: boolean): void;
  setKind(kind: "people" | "agents", on: boolean): void;
}

export const useAuthorship = create<AuthorshipState>()(
  persist(
    (set) => ({
      enabled: false, showPeople: true, showAgents: true,
      toggle: () => set((s) => ({ enabled: !s.enabled })),
      set: (enabled) => set({ enabled }),
      setKind: (kind, on) => set(kind === "people" ? { showPeople: on } : { showAgents: on }),
    }),
    { name: "typst-collab:authorship", version: 2, migrate: (s) => ({ showPeople: true, showAgents: true, ...(s as object) }) as AuthorshipState },
  ),
);

/** Whether text by this kind of author is tinted under the current legend toggles (the old "Server / agent" counts as an agent). */
export const isShown = (kind: "human" | "agent" | "server", s: Pick<AuthorshipState, "showPeople" | "showAgents"> = useAuthorship.getState()) => (kind === "human" ? s.showPeople : s.showAgents);
