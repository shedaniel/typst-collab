/** Presentation keyboard map (pure). */
export type PresentAction = "next" | "prev" | "first" | "last" | "black" | "white" | "laser" | "exit" | { go: number };

/**
 * `typed` is the page number typed so far (digits then Enter jump there, as in most presentation tools); the result
 * carries the new buffer.
 */
export function presentKey(e: { key: string; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; altKey: boolean }, typed: string): { action: PresentAction | null; typed: string } {
  if (e.metaKey || e.ctrlKey || e.altKey) return { action: null, typed: "" };
  if (/^[0-9]$/.test(e.key)) return { action: null, typed: (typed + e.key).slice(-4) };
  if (e.key === "Enter" && typed) return { action: { go: Number(typed) }, typed: "" };
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const map: Record<string, PresentAction> = {
    ArrowRight: "next", ArrowDown: "next", PageDown: "next", Enter: "next", n: "next", j: "next",
    ArrowLeft: "prev", ArrowUp: "prev", PageUp: "prev", Backspace: "prev", p: "prev", k: "prev",
    Home: "first", End: "last", b: "black", ".": "black", w: "white", ",": "white", l: "laser", Escape: "exit",
  };
  if (k === " ") return { action: e.shiftKey ? "prev" : "next", typed: "" };
  return { action: map[k] ?? null, typed: "" };
}

/** Largest CSS size of a w x h page that fits the screen (with an optional margin in px). */
export function fitPage(page: { w: number; h: number }, screen: { w: number; h: number }, margin = 0): { w: number; h: number; scale: number } {
  const scale = Math.max(0.01, Math.min((screen.w - 2 * margin) / page.w, (screen.h - 2 * margin) / page.h));
  return { w: Math.round(page.w * scale), h: Math.round(page.h * scale), scale };
}
