import { create } from "zustand";

/** Whether the export dialog is open (opened from the Export menu, the command palette or Mod-Shift-E). */
export const useExportDialog = create<{ open: boolean; setOpen(open: boolean): void }>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));
