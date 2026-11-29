import { useEffect } from "react";
import { useUi } from "~/lib/uiStore";
import { toast } from "~/lib/toasts";
import { useWorkspace } from "./store";
import { formatDocument } from "@codemirror/lsp-client";
import { editorBridge } from "~/features/editor/bridge";
import { useLsp } from "~/features/editor/lsp/store";

/** Workspace-level keys. Captured early so the browser's own Cmd-P / Cmd-S / Cmd-Shift-F never win. */
export function useWorkspaceShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      const typing = el.isContentEditable || el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT";
      if (e.key === "Escape" && useWorkspace.getState().following != null && !document.querySelector("dialog[open]")) { useWorkspace.getState().follow(null); return; }
      if (e.key === "?" && !typing && !e.metaKey && !e.ctrlKey) { e.preventDefault(); useWorkspace.getState().setShortcutsOpen(true); return; }
      // Browser-reserved combos (Cmd/Ctrl+W/T/N, Ctrl+Tab, …) cannot be intercepted, so tab and file actions use Alt chords,
      // matched on `code` so they survive layouts and macOS Option-dead-keys. In fullscreen with Keyboard Lock, Cmd/Ctrl+W works too.
      const wsx = useWorkspace.getState();
      if (e.altKey && !e.metaKey && !e.ctrlKey && !typing) {
        if (e.code === "KeyW" && wsx.active) { e.preventDefault(); wsx.close(wsx.active); return; }
        if (e.code === "KeyN") { e.preventDefault(); document.querySelector<HTMLElement>('[aria-label="New file"]')?.click(); return; }
        if (e.shiftKey && (e.code === "BracketRight" || e.code === "BracketLeft")) {
          e.preventDefault();
          const i = wsx.tabs.indexOf(wsx.active ?? ""), n = wsx.tabs.length;
          const next = wsx.tabs[(i + (e.code === "BracketRight" ? 1 : -1) + n) % n];
          if (next) wsx.open(next, { pin: true });
          return;
        }
      }
      if (document.fullscreenElement && (e.metaKey || e.ctrlKey) && e.code === "KeyW" && wsx.active) { e.preventDefault(); wsx.close(wsx.active); return; }
      const mod = e.metaKey || e.ctrlKey;
      if (!mod || e.altKey) return;
      const k = e.key.toLowerCase();
      const ws = useWorkspace.getState();
      const ui = useUi.getState();
      const modalOpen = !!document.querySelector("dialog[open]:not(.qo)");
      if (modalOpen && k !== "p" && k !== "k") return;

      if (k === "p" && !e.shiftKey) { e.preventDefault(); ws.setQuickOpen(ws.quickOpen === "files" ? null : "files"); }
      else if (k === "k" && !e.shiftKey) { e.preventDefault(); ws.setQuickOpen(ws.quickOpen === "commands" ? null : "commands"); }
      else if (k === "p" && e.shiftKey) { e.preventDefault(); ws.setQuickOpen("commands"); }
      else if (k === "f" && e.shiftKey) { e.preventDefault(); ui.set("sidebarOpen", true); ui.set("sidebarTab", "search"); }
      else if (k === "\\") { e.preventDefault(); ui.set("sidebarOpen", !ui.sidebarOpen); }
      else if (k === "j") { e.preventDefault(); ui.set("panelOpen", !ui.panelOpen); }
      else if (k === "s") {
        e.preventDefault();
        const view = editorBridge.view;
        if (ui.formatOnSave && view && useLsp.getState().status === "ready") { formatDocument(view); toast.success("Formatted", "Changes are saved as you type."); }
        else toast.info("Saved", "Changes are saved automatically as you type.");
      }
      else if (k === "o" && e.shiftKey) { e.preventDefault(); ws.setQuickOpen("symbols"); }
      else if ((k === "=" || k === "+") && document.activeElement?.closest(".cm-editor")) { e.preventDefault(); ui.set("fontSize", Math.min(26, ui.fontSize + 1)); }
      else if (k === "-" && document.activeElement?.closest(".cm-editor")) { e.preventDefault(); ui.set("fontSize", Math.max(10, ui.fontSize - 1)); }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
}
