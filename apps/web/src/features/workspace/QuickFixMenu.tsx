import { ContextMenu } from "~/ui/Menu";
import { useLsp } from "~/features/editor/lsp/store";

export function QuickFixMenu() {
  const fixes = useLsp((s) => s.quickFixes);
  const close = () => useLsp.getState().set({ quickFixes: null });
  return (
    <ContextMenu
      point={fixes ? { x: fixes.x, y: fixes.y } : null} onClose={close}
      items={fixes ? [{ heading: "Quick fixes" }, ...fixes.items.map((f, i) => ({ id: `f${i}`, label: f.title, onSelect: f.apply }))] : []}
    />
  );
}
