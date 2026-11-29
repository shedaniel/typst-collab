import { create } from "zustand";
import type { RefItem } from "./bibIndex";

export type BibDialog =
  | { kind: "edit"; key: string; path: string }
  | { kind: "new" }
  | { kind: "add"; tab: "lookup" | "paste"; query?: string };

interface BibUi {
  /** `path#key` of the expanded row. */
  open: string | null;
  dialog: BibDialog | null;
  /** Bumped to ask the panel to scroll a row into view (e.g. from an editor hover card). */
  reveal: { id: string; seq: number } | null;
  set(p: Partial<Omit<BibUi, "set">>): void;
}

export const itemId = (it: Pick<RefItem, "path" | "key">) => `${it.path}#${it.key}`;

let seq = 0;
export const useBibUi = create<BibUi>((set) => ({ open: null, dialog: null, reveal: null, set: (p) => set(p) }));
export const revealItem = (it: Pick<RefItem, "path" | "key">) => useBibUi.getState().set({ open: itemId(it), reveal: { id: itemId(it), seq: ++seq } });
