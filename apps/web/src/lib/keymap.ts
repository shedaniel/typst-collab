import { create } from "zustand";
import { persist } from "zustand/middleware";
import { isMac } from "./platform";

/** One rebindable action. Bindings are written CodeMirror-style: "Mod-Shift-k" (Mod = Cmd on macOS, Ctrl elsewhere). */
export interface ActionDef { id: string; label: string; group: "Navigate" | "Write" | "Edit" | "Workspace" | "Tabs"; default: string }

export const ACTIONS: ActionDef[] = [
  { id: "palette.files", label: "Go to file", group: "Navigate", default: "Mod-p" },
  { id: "palette.commands", label: "Command palette", group: "Navigate", default: "Mod-k" },
  { id: "palette.symbols", label: "Go to symbol in file", group: "Navigate", default: "Mod-Shift-o" },
  { id: "search.project", label: "Find in project", group: "Navigate", default: "Mod-Shift-f" },
  { id: "nav.definition", label: "Go to definition", group: "Navigate", default: "F12" },
  { id: "nav.references", label: "Find references", group: "Navigate", default: "Shift-F12" },
  { id: "nav.peek", label: "Peek definition", group: "Navigate", default: "Alt-F12" },
  { id: "write.bold", label: "Bold", group: "Write", default: "Mod-b" },
  { id: "write.italic", label: "Italic", group: "Write", default: "Mod-i" },
  { id: "write.raw", label: "Inline code", group: "Write", default: "Mod-e" },
  { id: "write.math", label: "Inline math", group: "Write", default: "Mod-Shift-m" },
  { id: "write.link", label: "Link", group: "Write", default: "Mod-Shift-k" },
  { id: "write.deeper", label: "Deeper heading", group: "Write", default: "Mod-]" },
  { id: "write.shallower", label: "Shallower heading", group: "Write", default: "Mod-[" },
  { id: "write.comment", label: "Toggle comment", group: "Write", default: "Mod-/" },
  { id: "write.symbols", label: "Math & symbol palette", group: "Write", default: "Mod-Alt-s" },
  { id: "edit.duplicate", label: "Duplicate line", group: "Edit", default: "Mod-Shift-d" },
  { id: "edit.format", label: "Format document", group: "Edit", default: "Shift-Alt-f" },
  { id: "edit.rename", label: "Rename symbol", group: "Edit", default: "F2" },
  { id: "edit.quickfix", label: "Quick fix", group: "Edit", default: "Mod-." },
  { id: "ws.sidebar", label: "Toggle sidebar", group: "Workspace", default: "Mod-\\" },
  { id: "ws.problems", label: "Toggle problems", group: "Workspace", default: "Mod-j" },
  { id: "ws.save", label: "Save (formats when enabled)", group: "Workspace", default: "Mod-s" },
  { id: "tab.close", label: "Close tab", group: "Tabs", default: "Alt-w" },
  { id: "tab.next", label: "Next tab", group: "Tabs", default: "Shift-Alt-]" },
  { id: "tab.prev", label: "Previous tab", group: "Tabs", default: "Shift-Alt-[" },
  { id: "file.new", label: "New file", group: "Tabs", default: "Alt-n" },
];

/** Combos the browser keeps for itself: pages cannot intercept these (installing the app or focus mode lifts some). */
const RESERVED = new Set(["Mod-w", "Mod-t", "Mod-n", "Mod-Shift-n", "Mod-Shift-t", "Mod-Shift-w", "Ctrl-Tab", "Ctrl-Shift-Tab", "Mod-q", "Mod-l", "Mod-m", "Mod-h", "Ctrl-w", "Ctrl-t", "Ctrl-n", ...Array.from({ length: 9 }, (_, i) => `Mod-${i + 1}`)]);

interface KeymapState {
  overrides: Record<string, string>;
  /** Bumps on every change so editors can rebuild their keymaps. */
  version: number;
  set(id: string, spec: string): void;
  reset(id: string): void;
  resetAll(): void;
}

export const useKeymap = create<KeymapState>()(persist((set) => ({
  overrides: {}, version: 0,
  set: (id, spec) => set((s) => ({ overrides: { ...s.overrides, [id]: spec }, version: s.version + 1 })),
  reset: (id) => set((s) => { const o = { ...s.overrides }; delete o[id]; return { overrides: o, version: s.version + 1 }; }),
  resetAll: () => set((s) => ({ overrides: {}, version: s.version + 1 })),
}), { name: "typst-collab:keymap", version: 1 }));

const defaults = new Map(ACTIONS.map((a) => [a.id, a.default]));

/** Current binding for an action (user override, else default). */
export const keyOf = (id: string): string => useKeymap.getState().overrides[id] ?? defaults.get(id) ?? "";

export const isReserved = (spec: string) => RESERVED.has(spec);

/** Actions currently bound to `spec`, optionally ignoring one. */
export function conflictsFor(spec: string, ignoreId?: string): ActionDef[] {
  return ACTIONS.filter((a) => a.id !== ignoreId && keyOf(a.id) === spec);
}

const CODE_KEYS: Record<string, string> = {
  Slash: "/", Backslash: "\\", BracketLeft: "[", BracketRight: "]", Period: ".", Comma: ",", Equal: "=", Minus: "-", Semicolon: ";", Quote: "'", Backquote: "`", Space: "Space",
};

/**
 * Canonical spec for a key event: modifiers in the order Mod, Ctrl, Shift, Alt, then the key. Uses `code` for letters,
 * digits and punctuation so Option-dead-keys on macOS and non-US layouts bind to the physical key.
 */
export function eventToSpec(e: KeyboardEvent): string | null {
  if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return null;
  let key: string;
  if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3).toLowerCase();
  else if (/^Digit\d$/.test(e.code)) key = e.code.slice(5);
  else if (CODE_KEYS[e.code]) key = CODE_KEYS[e.code]!;
  else key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const mods: string[] = [];
  const mod = isMac ? e.metaKey : e.ctrlKey;
  if (mod) mods.push("Mod");
  if (isMac && e.ctrlKey) mods.push("Ctrl");
  if (!isMac && e.metaKey) mods.push("Meta");
  if (e.shiftKey) mods.push("Shift");
  if (e.altKey) mods.push("Alt");
  // a bare letter would break typing: require a modifier unless it is a function/navigation key
  if (!mods.length && key.length === 1) return null;
  return [...mods, key].join("-");
}

/** Which action (if any) a key event triggers. */
export function actionFor(e: KeyboardEvent): string | null {
  const spec = eventToSpec(e);
  if (!spec) return null;
  const { overrides } = useKeymap.getState();
  for (const a of ACTIONS) if ((overrides[a.id] ?? a.default) === spec) return a.id;
  return null;
}

