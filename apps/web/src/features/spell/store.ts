import { create } from "zustand";
import { persist } from "zustand/middleware";

/** Per-person spelling preferences (this browser). The shared project dictionary lives in the Y.Doc. */
interface SpellPrefs {
  enabled: boolean;
  /** "auto" follows `#set text(lang:)` and the project language, then the browser language. */
  lang: string;
  checkComments: boolean;
  writingChecks: boolean;
  ignoreCaps: boolean;
  ignoreCamel: boolean;
  personal: string[];
  set<K extends keyof Omit<SpellPrefs, "set" | "addPersonal" | "removePersonal">>(k: K, v: SpellPrefs[K]): void;
  addPersonal(word: string): void;
  removePersonal(word: string): void;
}

export const useSpellPrefs = create<SpellPrefs>()(persist((set) => ({
  enabled: true, lang: "auto", checkComments: false, writingChecks: false, ignoreCaps: true, ignoreCamel: true, personal: [],
  set: (k, v) => set({ [k]: v } as Partial<SpellPrefs>),
  addPersonal: (w) => set((s) => (s.personal.includes(w) ? s : { personal: [...s.personal, w].sort((a, b) => a.localeCompare(b)) })),
  removePersonal: (w) => set((s) => ({ personal: s.personal.filter((x) => x !== w) })),
}), { name: "typst-collab:spell", version: 1 }));

export interface Misspelling { from: number; to: number; word: string; lang: string; kind: "spelling" | "repeat" | "space"; line: number }

/** Live results for the file in the editor. */
interface SpellRuntime {
  items: Misspelling[];
  status: "off" | "idle" | "checking" | "loading" | "unavailable";
  /** Dictionaries in use for the current file, e.g. ["en", "de"]. */
  langs: string[];
  /** Bumped when any dictionary (project or personal) changes so the editor re-scans. */
  dictVersion: number;
  projectWords: string[];
  ignoredInFile: Record<string, string[]>;
  set(p: Partial<Omit<SpellRuntime, "set">>): void;
}

export const useSpellRuntime = create<SpellRuntime>((set) => ({
  items: [], status: "idle", langs: [], dictVersion: 0, projectWords: [], ignoredInFile: {}, set: (p) => set(p),
}));
