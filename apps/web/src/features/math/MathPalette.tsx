import { useCallback, useMemo } from "react";
import type { EditorView } from "@codemirror/view";
import { Popover } from "~/ui/Popover";
import { editorBridge } from "~/features/editor/bridge";
import { useEditorStatus } from "~/features/editor/status";
import { SymbolPicker } from "./SymbolPicker";
import { usePalette, type PaletteAnchor } from "./paletteStore";
import { insertItem, insertTemplate } from "./insert";

/** Open the palette: under a toolbar button, or at the editor caret. */
export function openMathPalette(anchor?: HTMLElement | null, initial?: string | null) {
  const view = editorBridge.view;
  let a: PaletteAnchor | null = anchor ? { el: anchor } : null;
  if (!a && view) {
    const c = view.coordsAtPos(view.state.selection.main.head);
    if (c) a = { x: c.left, y: c.bottom + 6 };
  }
  usePalette.getState().show(a, initial);
}

/** Editor command (keyboard / palette / math mode). */
export const openMathPaletteCommand = (view: EditorView) => {
  void view;
  openMathPalette(null);
  return true;
};

/** The floating math & symbol palette for the editor. Mounted once by the workspace. */
export function MathPalette() {
  const { open, anchor, initial, hide } = usePalette();
  const inMath = useEditorStatus((s) => s.format.mode === "math");
  const close = useCallback(() => { hide(); requestAnimationFrame(() => editorBridge.focus()); }, [hide]);
  const anchorRef = useMemo(() => ({ current: anchor && "el" in anchor ? anchor.el : null }), [anchor]);
  const point = anchor && "x" in anchor ? { x: anchor.x, y: anchor.y } : anchor ? undefined : { x: innerWidth / 2 - 210, y: 120 };
  if (!open) return null;
  return (
    <Popover open={open} onClose={close} anchor={anchorRef} point={point} placement="bottom-start" className="symp-pop" label="Math and symbol palette">
      <SymbolPicker
        autoFocus inMath={inMath} initial={initial} onEscape={close}
        onPick={(item, opts) => { const v = editorBridge.view; if (!v) return; insertItem(v, item, opts); if (opts.close) close(); }}
        onTemplate={(tpl, opts) => { const v = editorBridge.view; if (!v) return; insertTemplate(v, tpl); if (opts.close) close(); }}
      />
    </Popover>
  );
}
