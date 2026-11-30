import { useEffect, useRef, type RefObject } from "react";

/**
 * Bottom sheets on phones: while a sheet is open it owns one history entry, so the Android back button and the iOS swipe-back close
 * the sheet instead of leaving the page. Closing it any other way removes the entry again.
 */
export function useSheetHistory(active: boolean, close: () => void): void {
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!active) return;
    const id = Math.random().toString(36).slice(2);
    try { history.pushState({ ...(history.state ?? {}), __sheet: id }, ""); } catch { return; }
    let popped = false;
    const onPop = () => { popped = true; closeRef.current(); };
    window.addEventListener("popstate", onPop, { once: true });
    return () => {
      window.removeEventListener("popstate", onPop);
      if (!popped && (history.state as { __sheet?: string } | null)?.__sheet === id) history.back();
    };
  }, [active]);
}

/**
 * Swipe a sheet down to dismiss it: drag from `handle` (the grab bar and header). Past 90 px (or a quick flick) it closes; otherwise it
 * springs back. Only touch and pen start a drag, so mouse text selection is untouched.
 */
export function useSheetDrag(panel: RefObject<HTMLElement | null>, handle: RefObject<HTMLElement | null>, onClose: () => void, enabled: boolean, deps: unknown[] = []): void {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const h = handle.current, p = panel.current;
    if (!enabled || !h || !p) return;
    let startY = 0, dy = 0, t0 = 0, id = -1;
    const down = (e: PointerEvent) => {
      if (e.pointerType === "mouse" || (e.target as HTMLElement).closest("button, a, input, select, textarea")) return;
      id = e.pointerId; startY = e.clientY; dy = 0; t0 = e.timeStamp; h.setPointerCapture?.(id); p.style.transition = "none";
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== id) return;
      dy = Math.max(0, e.clientY - startY);
      p.style.transform = `translateY(${dy}px)`;
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId !== id) return;
      id = -1;
      p.style.transition = "transform 180ms ease";
      const fast = dy > 30 && (e.timeStamp - t0) < 220;
      if (dy > 90 || fast) { p.style.transform = "translateY(100%)"; window.setTimeout(() => { closeRef.current(); p.style.transform = ""; p.style.transition = ""; }, 160); }
      else { p.style.transform = ""; window.setTimeout(() => { p.style.transition = ""; }, 200); }
    };
    h.addEventListener("pointerdown", down); h.addEventListener("pointermove", move); h.addEventListener("pointerup", up); h.addEventListener("pointercancel", up);
    return () => { h.removeEventListener("pointerdown", down); h.removeEventListener("pointermove", move); h.removeEventListener("pointerup", up); h.removeEventListener("pointercancel", up); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, panel, handle, ...deps]);
}
