import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { usePhone } from "~/lib/useMedia";
import { useSheetDrag, useSheetHistory } from "./sheet";

export type Placement = "bottom-start" | "bottom-end" | "bottom" | "right-start" | "top-start";

interface PopoverProps {
  open: boolean;
  onClose(): void;
  /** Element the popover hangs from; ignored when `point` is given. */
  anchor?: RefObject<HTMLElement | null>;
  /** Absolute viewport point (context menus). */
  point?: { x: number; y: number };
  placement?: Placement;
  className?: string;
  role?: string;
  label?: string;
  children: ReactNode;
}

const MARGIN = 8;

/** Portaled, viewport-aware popover that closes on outside press / Escape and restores focus. */
export function Popover({ open, onClose, anchor, point, placement = "bottom-start", className = "", role = "dialog", label, children }: PopoverProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const returnFocus = useRef<Element | null>(null);
  const phone = usePhone();
  const sheet = phone && !className.includes("keep-popover");
  const grabRef = useRef<HTMLDivElement>(null);
  useSheetHistory(open && sheet, onClose);
  useSheetDrag(ref, grabRef, onClose, open && sheet, [open]);

  useLayoutEffect(() => {
    if (!open) { setPos(null); return; }
    const el = ref.current;
    if (!el) return;
    if (sheet) { setPos({ left: 0, top: 0 }); return; } // a bottom sheet is placed by CSS
    const w = el.offsetWidth, h = el.offsetHeight;
    let left: number, top: number;
    if (point) {
      left = point.x; top = point.y;
    } else {
      const r = anchor?.current?.getBoundingClientRect();
      if (!r) return;
      switch (placement) {
        case "bottom-end": left = r.right - w; top = r.bottom + 6; break;
        case "bottom": left = r.left + r.width / 2 - w / 2; top = r.bottom + 6; break;
        case "right-start": left = r.right + 6; top = r.top; break;
        case "top-start": left = r.left; top = r.top - h - 6; break;
        default: left = r.left; top = r.bottom + 6;
      }
      if (placement === "bottom-start" || placement === "bottom-end" || placement === "bottom") {
        if (top + h > innerHeight - MARGIN && r.top - h - 6 > MARGIN) top = r.top - h - 6;
      }
    }
    left = Math.max(MARGIN, Math.min(left, innerWidth - w - MARGIN));
    top = Math.max(MARGIN, Math.min(top, innerHeight - h - MARGIN));
    setPos({ left, top });
  }, [open, anchor, point, placement, children, sheet]);

  // `onClose` is usually an inline arrow (new every render): read it through a ref so re-renders neither re-attach the
  // listeners nor, above all, run the focus-restoring cleanup while the popover is still open (that yanked focus out
  // of any input inside it on every keystroke).
  const onCloseRef = useRef(onClose);
  useLayoutEffect(() => { onCloseRef.current = onClose; });

  // focus goes back to where it was only when the popover really closes (or unmounts)
  useEffect(() => {
    if (!open) return;
    returnFocus.current = document.activeElement;
    return () => {
      const prev = returnFocus.current;
      if (prev instanceof HTMLElement && document.contains(prev) && !document.activeElement?.closest("[data-keep-focus]")) prev.focus?.({ preventScroll: true });
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = () => onCloseRef.current();
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || anchor?.current?.contains(t)) return;
      close();
    };
    const onKey = (e: KeyboardEvent) => {
      // a field with something to cancel (data-escape-own) handles its own Escape first
      if (e.key === "Escape" && !(e.target as Element | null)?.closest?.("[data-escape-own]")) { e.stopPropagation(); close(); }
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", close);
    if (!sheet) window.addEventListener("resize", close); // the keyboard resizes the page on phones: a sheet stays
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", close);
      if (!sheet) window.removeEventListener("resize", close);
    };
  }, [open, anchor, sheet]);

  if (!open) return null;
  if (sheet) {
    return createPortal(
      <>
        <div className="sheet-scrim" aria-hidden="true" />
        <div ref={ref} role={role} aria-label={label} className={`popover popover--sheet ${className}`}>
          <div ref={grabRef} className="sheet-grab" aria-hidden="true"><i /></div>
          {children}
        </div>
      </>,
      document.body,
    );
  }
  return createPortal(
    <div
      ref={ref}
      role={role}
      aria-label={label}
      className={`popover ${className}`}
      style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999, visibility: pos ? "visible" : "hidden" }}
    >
      {children}
    </div>,
    document.body,
  );
}
