import { useRef } from "react";

interface ResizerProps {
  orientation: "vertical" | "horizontal";
  /** Called continuously with the pointer delta (px) since drag start. */
  onDrag(delta: number): void;
  onStart?(): void;
  onEnd?(): void;
  label: string;
  /** Keyboard step in px */
  onNudge?(delta: number): void;
}

/** A thin drag handle between panes. Vertical = splits left/right. */
export function Resizer({ orientation, onDrag, onStart, onEnd, label, onNudge }: ResizerProps) {
  const start = useRef(0);
  const horizontalBar = orientation === "horizontal";

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    start.current = horizontalBar ? e.clientY : e.clientX;
    document.body.classList.add("is-resizing", horizontalBar ? "is-resizing-y" : "is-resizing-x");
    onStart?.();
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    onDrag((horizontalBar ? e.clientY : e.clientX) - start.current);
  };
  const end = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    document.body.classList.remove("is-resizing", "is-resizing-x", "is-resizing-y");
    onEnd?.();
  };

  return (
    <div
      className={`resizer resizer--${orientation}`}
      role="separator"
      aria-orientation={horizontalBar ? "horizontal" : "vertical"}
      aria-label={label}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 40 : 12;
        const keys = horizontalBar ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
        if (e.key === keys[0]) { e.preventDefault(); onNudge?.(-step); }
        if (e.key === keys[1]) { e.preventDefault(); onNudge?.(step); }
      }}
    />
  );
}
