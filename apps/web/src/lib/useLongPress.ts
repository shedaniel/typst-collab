import { useRef } from "react";

/**
 * Long-press for touch screens, where there is no right-click: iOS Safari never sends `contextmenu` for a press, and a hover card or an
 * actions menu must not depend on a mouse. Fires after `ms` unless the finger moves; the click that follows a long press is swallowed.
 */
export function useLongPress(onLongPress: (e: { x: number; y: number }) => void, ms = 480) {
  const timer = useRef(0);
  const start = useRef<{ x: number; y: number } | null>(null);
  const fired = useRef(false);
  const cancel = () => { window.clearTimeout(timer.current); start.current = null; };
  return {
    onPointerDown: (e: React.PointerEvent) => {
      if (e.pointerType === "mouse") return;
      fired.current = false;
      start.current = { x: e.clientX, y: e.clientY };
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => { fired.current = true; const s = start.current; if (s) { try { navigator.vibrate?.(8); } catch { /* no haptics */ } onLongPress(s); } }, ms);
    },
    onPointerMove: (e: React.PointerEvent) => { const s = start.current; if (s && Math.hypot(e.clientX - s.x, e.clientY - s.y) > 9) cancel(); },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    /** Put on `onClickCapture`: ignores the tap that ends a long press. */
    onClickCapture: (e: React.MouseEvent) => { if (fired.current) { fired.current = false; e.preventDefault(); e.stopPropagation(); } },
  };
}
