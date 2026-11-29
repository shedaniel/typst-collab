import { create } from "zustand";

export type ToastKind = "info" | "success" | "error";
export interface Toast {
  id: number;
  kind: ToastKind;
  title: string;
  detail?: string;
  action?: { label: string; run: () => void };
}

interface ToastState {
  toasts: Toast[];
  push(t: Omit<Toast, "id">, ttl?: number): number;
  dismiss(id: number): void;
  /** Change a live toast (countdowns). */
  update(id: number, patch: Partial<Omit<Toast, "id">>): void;
}

let nextId = 1;

export const useToasts = create<ToastState>((set, get) => ({
  toasts: [],
  push(t, ttl) {
    const id = nextId++;
    set((s) => ({ toasts: [...s.toasts.slice(-4), { ...t, id }] }));
    const life = ttl ?? (t.kind === "error" ? 8000 : 4000);
    if (life > 0) setTimeout(() => get().dismiss(id), life);
    return id;
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((x) => x.id !== id) })),
  update: (id, patch) => set((s) => ({ toasts: s.toasts.map((x) => (x.id === id ? { ...x, ...patch } : x)) })),
}));

export const toast = {
  info: (title: string, detail?: string) => useToasts.getState().push({ kind: "info", title, detail }),
  success: (title: string, detail?: string) => useToasts.getState().push({ kind: "success", title, detail }),
  error: (title: string, detail?: string) => {
    // a rate-limit countdown is already on screen: it says the same thing, with the time left
    if (suppress?.(detail)) return 0;
    return useToasts.getState().push({ kind: "error", title, detail });
  },
};

let suppress: ((detail?: string) => boolean) | null = null;
/** The rate-limit notices install a predicate that drops duplicate error toasts while a countdown is live. */
export const setToastSuppressor = (fn: ((detail?: string) => boolean) | null) => { suppress = fn; };
