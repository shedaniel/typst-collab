import { useEffect, useRef, type ReactNode } from "react";
import { usePhone } from "~/lib/useMedia";
import { useSheetDrag, useSheetHistory } from "./sheet";
import { X } from "lucide-react";

interface DialogProps {
  open: boolean;
  onClose(): void;
  title: string;
  description?: string;
  width?: number;
  /** Side drawers slide in from the right instead of centering. */
  variant?: "modal" | "drawer";
  children: ReactNode;
  footer?: ReactNode;
  /** Extra content under the title block (e.g. version chips). */
  headerExtra?: ReactNode;
}

/** Native <dialog>: focus trap, Escape and inert background come from the platform. */
export function Dialog({ open, onClose, title, description, width = 480, variant = "modal", children, footer, headerExtra }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const headRef = useRef<HTMLElement>(null);
  const phone = usePhone();
  useSheetHistory(open && phone, onClose);
  useSheetDrag(ref, headRef, onClose, open && phone, [open]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      el.showModal();
      // land on the first field, not the close button
      requestAnimationFrame(() => el.querySelector<HTMLElement>(".dialog__body input:not([type=hidden]):not([hidden]), .dialog__body textarea, .dialog__body select")?.focus({ preventScroll: true }));
    }
    if (!open && el.open) el.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      className={`dialog dialog--${variant}${phone ? " is-sheet" : ""}`}
      style={{ ["--dialog-w" as string]: `${width}px` }}
      aria-labelledby="dialog-title"
      aria-describedby={description ? "dialog-desc" : undefined}
      onClose={onClose}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      {open && (
        <div className="dialog__panel">
          <header className="dialog__head" ref={headRef}>
            <div>
              <h2 id="dialog-title" className="dialog__title">{title}</h2>
              {description && <p id="dialog-desc" className="dialog__desc">{description}</p>}
              {headerExtra}
            </div>
            <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}><X size={16} /></button>
          </header>
          <div className="dialog__body">{children}</div>
          {footer && <footer className="dialog__foot">{footer}</footer>}
        </div>
      )}
    </dialog>
  );
}
