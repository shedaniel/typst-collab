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

const DELAY = 450;

/** Small hover/focus hint. Wraps a single interactive child (button, link, …). */
export function Tip({ label, shortcut, desc, side = "bottom", children }: TipProps) {
  const id = useId();
  const [rect, setRect] = useState<DOMRect | null>(null);
  const timer = useRef<number>(0);
  const tipRef = useRef<HTMLDivElement>(null);

  // keep the tooltip inside the viewport (buttons at the window edge)
  useLayoutEffect(() => {
    const el = tipRef.current;
    if (!el || !rect) return;
    const r = el.getBoundingClientRect();
    const dx = r.right > innerWidth - 6 ? innerWidth - 6 - r.right : r.left < 6 ? 6 - r.left : 0;
    if (dx) el.style.left = `${parseFloat(el.style.left) + dx}px`;
  }, [rect]);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const show = (el: Element, immediate: boolean) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setRect(el.getBoundingClientRect()), immediate ? 0 : DELAY);
  };
  const hide = () => {
    window.clearTimeout(timer.current);
    setRect(null);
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
