import { canEditNow } from "~/features/auth/access";
import { useEffect } from "react";
import { useUi } from "~/lib/uiStore";
import { toast } from "~/lib/toasts";
import { useWorkspace } from "./store";
import { formatDocument } from "@codemirror/lsp-client";
import { editorBridge } from "~/features/editor/bridge";
import { useLsp } from "~/features/editor/lsp/store";
import { actionFor } from "~/lib/keymap";
import { useExportDialog } from "~/features/export/store";
import { exportAllowedNow } from "~/features/export/allowed";
import { fileKind } from "~/features/notes/kind";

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
      const act = actionFor(e);
      const modalOpenNow = !!document.querySelector("dialog[open]:not(.qo)");
      const palette = act === "palette.files" || act === "palette.commands";
      if (act && (!modalOpenNow || palette) && (!typing || act.startsWith("palette") || act.startsWith("ws.") || act === "search.project")) {
        const ui0 = useUi.getState();
        const done = (() => {
          switch (act) {
            case "palette.files": e.preventDefault(); wsx.setQuickOpen(wsx.quickOpen === "files" ? null : "files"); return true;
            case "palette.commands": e.preventDefault(); wsx.setQuickOpen(wsx.quickOpen === "commands" ? null : "commands"); return true;
            case "palette.symbols": e.preventDefault(); wsx.setQuickOpen("symbols"); return true;
            case "search.project": e.preventDefault(); ui0.set("sidebarOpen", true); ui0.set("sidebarTab", "search"); return true;
            case "ws.sidebar": e.preventDefault(); ui0.set("sidebarOpen", !ui0.sidebarOpen); return true;
            case "ws.problems": e.preventDefault(); ui0.set("panelOpen", !ui0.panelOpen); return true;
            case "ws.save": {
              e.preventDefault();
              const view = editorBridge.view;
              if (ui0.formatOnSave && view && canEditNow() && useLsp.getState().status === "ready" && fileKind(editorBridge.path ?? "") === "typst") { formatDocument(view); toast.success("Formatted", "Changes are saved as you type."); }
              else toast.info("Saved", "Changes are saved automatically as you type.");
              return true;
            }
            case "tab.close": if (!wsx.active) return false; e.preventDefault(); wsx.close(wsx.active); return true;
            case "file.new": e.preventDefault(); document.querySelector<HTMLElement>('[aria-label="New file"]')?.click(); return true;
            case "tab.next": case "tab.prev": {
              e.preventDefault();
              const i = wsx.tabs.indexOf(wsx.active ?? ""), n = wsx.tabs.length;
              const next = wsx.tabs[(i + (act === "tab.next" ? 1 : -1) + n) % n];
              if (next) wsx.open(next, { pin: true });
              return true;
            }
            default: return false; // editor actions are bound inside CodeMirror
          }
        })();
        if (done) return;
      }
      if (document.fullscreenElement && (e.metaKey || e.ctrlKey) && e.code === "KeyW" && wsx.active) { e.preventDefault(); wsx.close(wsx.active); return; }
      const mod = e.metaKey || e.ctrlKey;
      if (!mod || e.altKey) return;
      const k = e.key.toLowerCase();
      const ws = useWorkspace.getState();
      const ui = useUi.getState();
      const modalOpen = !!document.querySelector("dialog[open]:not(.qo)");
      if (modalOpen && k !== "p" && k !== "k") return;

      if (k === "p" && e.shiftKey) { e.preventDefault(); ws.setQuickOpen("commands"); }
      else if (k === "e" && e.shiftKey) { e.preventDefault(); if (exportAllowedNow()) useExportDialog.getState().setOpen(true); }
      else if ((k === "=" || k === "+") && document.activeElement?.closest(".cm-editor")) { e.preventDefault(); ui.set("fontSize", Math.min(26, ui.fontSize + 1)); }
      else if (k === "-" && document.activeElement?.closest(".cm-editor")) { e.preventDefault(); ui.set("fontSize", Math.max(10, ui.fontSize - 1)); }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
}
