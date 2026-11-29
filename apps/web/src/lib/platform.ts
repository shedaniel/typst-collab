export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/** "Mod-Shift-F" -> "⌘⇧F" on macOS, "Ctrl+Shift+F" elsewhere. */
export function formatShortcut(spec: string): string {
  const parts = spec.split("-");
  const out = parts.map((p) => {
    switch (p) {
      case "Mod": return isMac ? "⌘" : "Ctrl";
      case "Shift": return isMac ? "⇧" : "Shift";
      case "Alt": return isMac ? "⌥" : "Alt";
      case "Ctrl": return isMac ? "⌃" : "Ctrl";
      case "ArrowUp": return "↑";
      case "ArrowDown": return "↓";
      case "ArrowLeft": return "←";
      case "ArrowRight": return "→";
      default: return p.length === 1 ? p.toUpperCase() : p;
    }
  });
  return isMac ? out.join("") : out.join("+");
}
