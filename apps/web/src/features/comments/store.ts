import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { ThreadKind } from "@typst-collab/shared";

export type CommentPopover =
  | { type: "thread"; id: string; path: string; pos: number; focusReply?: boolean }
  | { type: "compose"; kind: ThreadKind; path: string; from: number; to: number; quote: string };

interface CommentUiState {
  popover: CommentPopover | null;
  /** Thread under the pointer (drives the inline suggestion preview). */
  hover: string | null;
  /** Show resolved threads in the editor. */
  showResolved: boolean;
  set(patch: Partial<Pick<CommentUiState, "popover" | "hover" | "showResolved">>): void;
}

export const useCommentUi = create<CommentUiState>()(
  persist(
    (set) => ({ popover: null, hover: null, showResolved: false, set: (patch) => set(patch) }),
    { name: "typst-collab:comments", version: 1, partialize: (s) => ({ showResolved: s.showResolved }) },
  ),
);

/** The thread whose suggestion is previewed inline (open popover wins over hover). */
export const activeThreadId = (s: Pick<CommentUiState, "popover" | "hover">) => (s.popover?.type === "thread" ? s.popover.id : s.hover);
