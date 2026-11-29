import { Laptop, Moon, Sun } from "lucide-react";
import { Menu, useMenu } from "~/ui/Menu";
import { Tip } from "~/ui/Tooltip";
import { useUi, type Theme } from "~/lib/uiStore";

const LABEL: Record<Theme, string> = { system: "System", light: "Light", dark: "Dark" };

export function ThemeMenu() {
  const m = useMenu();
  const theme = useUi((s) => s.theme);
  const setTheme = useUi((s) => s.setTheme);
  const Icon = theme === "dark" ? Moon : theme === "light" ? Sun : Laptop;
  return (
    <>
      <Tip label={`Theme: ${LABEL[theme]}`}>
        <button ref={m.ref} type="button" className="icon-btn" aria-label={`Theme: ${LABEL[theme]}`} aria-haspopup="menu" aria-expanded={m.open} onClick={m.toggle}>
          <Icon size={16} />
        </button>
      </Tip>
      <Menu
        open={m.open} onClose={m.close} anchor={m.ref} placement="bottom-end" label="Theme"
        items={(["system", "light", "dark"] as Theme[]).map((t) => ({
          id: t, label: LABEL[t], checked: theme === t, onSelect: () => setTheme(t),
        }))}
      />
    </>
  );
}
