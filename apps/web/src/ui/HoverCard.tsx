import { cloneElement, useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from "react";
import { Popover, type Placement } from "./Popover";

interface HoverCardProps {
  /** Rich content. Rendered lazily, only while open. */
  content: ReactNode;
  placement?: Placement;
  /** Delay before opening (ms). */
  delay?: number;
  /** Accessible name for the card. */
  label?: string;
  children: ReactElement<Record<string, unknown>>;
}

/** Slightly later than the tooltip delay, so a quick pass never opens a card. */
const OPEN_DELAY = 500;
let lastClosed = 0;

/**
 * Hover/focus card for entities (people, files, projects). Unlike a tooltip the pointer can move into it, so it may hold
 * actions. Opens after a short delay (instantly when another card just closed), closes with a grace period, never opens
 * while typing, dragging or resizing, and is collision-aware through Popover.
 */
export function HoverCard({ content, placement = "bottom", delay = OPEN_DELAY, label, children }: HoverCardProps) {
  const ref = useRef<HTMLElement | null>(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  const openTimer = useRef(0);
  const closeTimer = useRef(0);

  useEffect(() => () => { window.clearTimeout(openTimer.current); window.clearTimeout(closeTimer.current); }, []);

  const show = (immediate = false) => {
    if (content == null || content === false) return;
    window.clearTimeout(closeTimer.current);
    if (open) return;
    window.clearTimeout(openTimer.current);
    const warm = performance.now() - lastClosed < 400;
    openTimer.current = window.setTimeout(() => { if (!document.body.classList.contains("is-resizing")) setOpen(true); }, immediate || warm ? 0 : delay);
  };
  const hide = () => {
    window.clearTimeout(openTimer.current);
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => setOpen((o) => { if (o) lastClosed = performance.now(); return false; }), 160);
  };
  const close = () => { window.clearTimeout(openTimer.current); setOpen((o) => { if (o) lastClosed = performance.now(); return false; }); };

  useEffect(() => {
    if (!open) return;
    window.addEventListener("keydown", close, true);
    window.addEventListener("dragstart", close, true);
    return () => { window.removeEventListener("keydown", close, true); window.removeEventListener("dragstart", close, true); };
  }, [open]);

  const orig = children.props as Record<string, ((e: never) => void) | undefined>;
  const child = cloneElement(children, {
    ref: (el: HTMLElement | null) => { ref.current = el; const r = (children as unknown as { ref?: unknown }).ref; if (typeof r === "function") (r as (e: HTMLElement | null) => void)(el); else if (r && typeof r === "object") (r as { current: unknown }).current = el; },
    "aria-describedby": open ? id : undefined,
    onPointerEnter: (e: React.PointerEvent) => { orig.onPointerEnter?.(e as never); if (e.pointerType === "mouse") show(); },
    onPointerLeave: (e: React.PointerEvent) => { orig.onPointerLeave?.(e as never); hide(); },
    onFocus: (e: React.FocusEvent) => { orig.onFocus?.(e as never); if (e.currentTarget.matches(":focus-visible")) show(true); },
    onBlur: (e: React.FocusEvent) => { orig.onBlur?.(e as never); hide(); },
    onPointerDown: (e: React.PointerEvent) => { orig.onPointerDown?.(e as never); close(); },
  });

  return (
    <>
      {child}
      <Popover open={open} onClose={close} anchor={ref} placement={placement} role="tooltip" label={label} className="hcard">
        <div id={id} onPointerEnter={() => show(true)} onPointerLeave={hide}>{content}</div>
      </Popover>
    </>
  );
}
