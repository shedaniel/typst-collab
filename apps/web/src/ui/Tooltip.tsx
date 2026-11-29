import { cloneElement, useEffect, useId, useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { createPortal } from "react-dom";
import { formatShortcut } from "~/lib/platform";

interface TipProps {
  label: string;
  /** e.g. "Mod-Shift-F" */
  shortcut?: string;
  /** One short extra line. */
  desc?: string;
  side?: "top" | "bottom" | "right";
  children: ReactElement<Record<string, unknown>>;
}

const DELAY = 400;
/** When one tip just closed, the neighbouring trigger shows its tip immediately (toolbar scanning feels instant). */
let lastClosed = 0;
const WARM_MS = 350;

/** Small hover/focus hint. Wraps a single interactive child (button, link, …). */
export function Tip({ label, shortcut, desc, side = "bottom", children }: TipProps) {
  const id = useId();
  const [rect, setRect] = useState<DOMRect | null>(null);
  const timer = useRef<number>(0);
  const tipRef = useRef<HTMLDivElement>(null);

  // collision handling: shift inside the viewport horizontally, flip when there is no room above or below
  useLayoutEffect(() => {
    const el = tipRef.current;
    if (!el || !rect) return;
    const r = el.getBoundingClientRect();
    const dx = r.right > innerWidth - 6 ? innerWidth - 6 - r.right : r.left < 6 ? 6 - r.left : 0;
    if (dx) el.style.left = `${parseFloat(el.style.left) + dx}px`;
    if (side !== "right" && (r.bottom > innerHeight - 6 || r.top < 6)) {
      const flipped = side === "top" ? rect.bottom + 8 : rect.top - 8 - r.height;
      el.style.transform = "translateX(-50%)";
      el.style.top = `${flipped}px`;
    }
  }, [rect, side]);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  // never show while typing or dragging
  useEffect(() => {
    if (!rect) return;
    const off = () => { lastClosed = performance.now(); setRect(null); };
    window.addEventListener("keydown", off, true);
    window.addEventListener("dragstart", off, true);
    window.addEventListener("scroll", off, true);
    return () => { window.removeEventListener("keydown", off, true); window.removeEventListener("dragstart", off, true); window.removeEventListener("scroll", off, true); };
  }, [rect]);

  const show = (el: Element, immediate: boolean) => {
    window.clearTimeout(timer.current);
    const warm = performance.now() - lastClosed < WARM_MS;
    timer.current = window.setTimeout(() => { if (!document.body.classList.contains("is-resizing")) setRect(el.getBoundingClientRect()); }, immediate || warm ? 0 : DELAY);
  };
  const hide = () => {
    window.clearTimeout(timer.current);
    setRect((r) => { if (r) lastClosed = performance.now(); return null; });
  };

  const orig = children.props as { onPointerEnter?: (e: React.PointerEvent) => void; onPointerLeave?: (e: React.PointerEvent) => void; onFocus?: (e: React.FocusEvent) => void; onBlur?: (e: React.FocusEvent) => void; onPointerDown?: (e: React.PointerEvent) => void };

  const child = cloneElement(children, {
    "aria-describedby": rect ? id : undefined,
    onPointerEnter: (e: React.PointerEvent) => { orig.onPointerEnter?.(e); if (e.pointerType === "mouse") show(e.currentTarget, false); },
    onPointerLeave: (e: React.PointerEvent) => { orig.onPointerLeave?.(e); hide(); },
    onPointerDown: (e: React.PointerEvent) => { orig.onPointerDown?.(e); hide(); },
    onFocus: (e: React.FocusEvent) => { orig.onFocus?.(e); if (e.currentTarget.matches(":focus-visible")) show(e.currentTarget, true); },
    onBlur: (e: React.FocusEvent) => { orig.onBlur?.(e); hide(); },
  });

  let style: React.CSSProperties | undefined;
  if (rect) {
    style =
      side === "top" ? { left: rect.left + rect.width / 2, top: rect.top - 8, transform: "translate(-50%, -100%)" }
      : side === "right" ? { left: rect.right + 8, top: rect.top + rect.height / 2, transform: "translateY(-50%)" }
      : { left: rect.left + rect.width / 2, top: rect.bottom + 8, transform: "translateX(-50%)" };
  }

  return (
    <>
      {child}
      {rect && style && createPortal(
        <div ref={tipRef} role="tooltip" id={id} className="tip" style={style}>
          <span className="tip__main">{label}{shortcut && <kbd className="tip__kbd">{formatShortcut(shortcut)}</kbd>}</span>
          {desc && <span className="tip__desc">{desc}</span>}
        </div>,
        document.body,
      )}
    </>
  );
}
