import { useLayoutEffect, useRef } from "react";
import { useWorkspace } from "~/features/workspace/store";
import { useEditorStatus } from "./status";
import { useLsp } from "./lsp/store";
import { chainAt } from "./Breadcrumbs";
import { fileKind } from "~/features/notes/kind";

/**
 * Headings whose line has scrolled above the top edge stay pinned there. Never shown at the very top, and never for a
 * heading that is itself visible. Its height is published so the editor keeps the caret clear of it (scroll margins).
 */
export function StickyHeadings() {
  const top = useEditorStatus((s) => s.topLine);
  const scrolled = useEditorStatus((s) => s.scrolled);
  const outline = useLsp((s) => s.outline);
  const active = useWorkspace((s) => s.active);
  const goto = useWorkspace((s) => s.goto);
  const ref = useRef<HTMLDivElement>(null);
  const chain = active && scrolled && top > 1 ? chainAt(outline.filter((o) => o.kind === "heading" && o.line < top), top - 1).slice(-3) : [];

  useLayoutEffect(() => {
    const h = chain.length ? ref.current?.offsetHeight ?? 0 : 0;
    if (useEditorStatus.getState().stickyHeight !== h) useEditorStatus.getState().set({ stickyHeight: h });
    return () => { useEditorStatus.getState().set({ stickyHeight: 0 }); };
  }, [chain.length]);

  if (!active || !chain.length) return null;
  return (
    <div className="sticky" ref={ref} aria-label="Current headings">
      {chain.map((c) => (
        <button key={c.line} type="button" className="sticky__row" style={{ ["--d" as string]: Math.min(c.depth, 4) }} onClick={() => goto({ path: active, line: c.line, column: 1 })}>{(fileKind(active) === "markdown" ? "#" : "=").repeat(c.depth + 1)} {c.name}</button>
      ))}
    </div>
  );
}
