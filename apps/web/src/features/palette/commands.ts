import { formatDocument } from "@codemirror/lsp-client";
import { goToDefinition } from "~/features/editor/navigation";
import { foldAll, unfoldAll } from "@codemirror/language";
import { openSearchPanel, gotoLine } from "@codemirror/search";
import type { Command } from "@codemirror/view";
import type { CollabSession } from "~/features/collab/session";
import { editorBridge } from "~/features/editor/bridge";
import { bold, demoteHeading, insertAtCursor, insertLink, inlineMath, inlineRaw, italic, promoteHeading, setHeadingLevel } from "~/features/editor/extensions/commands";
import { SNIPPETS } from "~/features/editor/extensions/snippets";
import { openMathPalette } from "~/features/math/MathPalette";
import { convertLatexCommand } from "~/features/math/commands";
import { moveSectionCommand } from "~/features/structure/editorStructure";
import { findReferencesCommand, quickFixCommand, renameCommand } from "~/features/editor/lsp/features";
import { exportPdf, exportPng, exportZip } from "~/features/export/exportActions";
import { useExportDialog } from "~/features/export/store";
import { previewHandle, usePreview } from "~/features/preview/store";
import { usePreviewTools } from "~/features/preview/tools";
import { setMainFile } from "~/features/files/fileOps";
import { useWorkspace } from "~/features/workspace/store";
import { useUi } from "~/lib/uiStore";
import { toast } from "~/lib/toasts";
import { canEditNow } from "~/features/auth/access";
import { exportAllowedNow } from "~/features/export/allowed";
import { getAssets, getDirs, getFiles, isTypstPath } from "@typst-collab/shared";
import { fileKind } from "~/features/notes/kind";
import { mdBold, mdCode, mdDeeper, mdItalic, mdLink, mdSetHeading, mdShallower } from "~/features/notes/commands";
import { createNote } from "~/features/files/fileOps";
import { aiCheckAvailableNow, useAiCheck } from "~/features/aicheck/store";

export interface PaletteCommand {
  id: string;
  label: string;
  group: string;
  shortcut?: string;
  keywords?: string;
  run(): void;
}

async function toggleFocusMode() {
  const kb = (navigator as unknown as { keyboard?: { lock(keys?: string[]): Promise<void>; unlock(): void } }).keyboard;
  if (document.fullscreenElement) { await document.exitFullscreen(); return; }
  await document.documentElement.requestFullscreen();
  try { await kb?.lock(["KeyW", "KeyT", "KeyN", "Tab", "KeyL", "KeyQ", "Digit1", "Digit2", "Digit3"]); } catch { /* not granted */ }
  document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement) kb?.unlock(); }, { once: true });
  toast.info("Focus mode", "Hold Esc to leave full screen. Cmd/Ctrl+W closes the current tab.");
}

const onView = (cmd: Command) => () => { const v = editorBridge.view; if (v) { v.focus(); cmd(v); } };

export function buildCommands(ctx: { projectId: string; projectName: string; session: CollabSession; mainFile: string }): PaletteCommand[] {
  const ws = useWorkspace.getState();
  const ui = useUi.getState();
  const nextTheme = { system: "light", light: "dark", dark: "system" } as const;
  const active = ws.active;
  const kind = active ? fileKind(active) : "typst";
  const typst = kind === "typst", md = kind === "markdown";

  const list: PaletteCommand[] = [
    { id: "file.open", label: "Go to file…", group: "Navigate", shortcut: "Mod-p", run: () => ws.setQuickOpen("files") },
    { id: "search.project", label: "Find in project", group: "Navigate", shortcut: "Mod-Shift-f", run: () => { ui.set("sidebarOpen", true); ui.set("sidebarTab", "search"); } },
    { id: "view.outline", label: "Show outline", group: "Navigate", run: () => { ui.set("sidebarOpen", true); ui.set("sidebarTab", "outline"); } },
    { id: "ed.sectionUp", label: "Move section up", group: "Edit", shortcut: "Alt-Shift-ArrowUp", keywords: "heading reorder", run: onView(moveSectionCommand(-1)) },
    { id: "ed.sectionDown", label: "Move section down", group: "Edit", shortcut: "Alt-Shift-ArrowDown", keywords: "heading reorder", run: onView(moveSectionCommand(1)) },
    { id: "view.files", label: "Show files", group: "Navigate", run: () => { ui.set("sidebarOpen", true); ui.set("sidebarTab", "files"); } },
    { id: "view.bib", label: "Show bibliography", group: "Navigate", keywords: "references citations bibtex cite", run: () => { ui.set("sidebarOpen", true); ui.set("sidebarTab", "bibliography"); } },
    { id: "bib.lookup", label: "Add reference by DOI, arXiv or ISBN…", group: "Insert", keywords: "bibliography citation bibtex cite lookup", run: () => { ui.set("sidebarOpen", true); ui.set("sidebarTab", "bibliography"); void import("~/features/bibliography/bibUi").then((m) => m.useBibUi.getState().set({ dialog: { kind: "add", tab: "lookup" } })); } },
    { id: "nav.symbol", label: "Go to symbol in file…", group: "Navigate", shortcut: "Mod-Shift-o", run: () => ws.setQuickOpen("symbols") },
    { id: "nav.line", label: "Go to line…", group: "Navigate", shortcut: "Mod-Alt-g", run: onView(gotoLine) },
    { id: "nav.def", label: "Go to definition", group: "Navigate", shortcut: "F12", run: onView(goToDefinition) },
    { id: "nav.refs", label: "Find references", group: "Navigate", shortcut: "Shift-F12", run: onView(findReferencesCommand) },

    { id: "ed.format", label: "Format document", group: "Edit", shortcut: "Shift-Alt-f", run: onView(formatDocument) },
    { id: "ed.rename", label: "Rename symbol", group: "Edit", shortcut: "F2", run: onView(renameCommand) },
    { id: "ed.fix", label: "Quick fix", group: "Edit", shortcut: "Mod-.", run: onView(quickFixCommand) },
    { id: "ed.find", label: "Find and replace in file", group: "Edit", shortcut: "Mod-f", run: onView(openSearchPanel) },
    { id: "ed.foldall", label: "Fold all", group: "Edit", run: onView(foldAll) },
    { id: "ed.unfoldall", label: "Unfold all", group: "Edit", run: onView(unfoldAll) },

    { id: "ins.bold", label: "Bold", group: "Format", shortcut: "Mod-b", run: onView(md ? mdBold : bold) },
    { id: "ins.italic", label: "Italic", group: "Format", shortcut: "Mod-i", run: onView(md ? mdItalic : italic) },
    { id: "ins.raw", label: "Inline code", group: "Format", shortcut: "Mod-e", run: onView(md ? mdCode : inlineRaw) },
    { id: "ins.math", label: "Inline math", group: "Format", shortcut: "Mod-Shift-m", run: onView(inlineMath) },
    { id: "ins.symbols", label: "Insert symbol or math structure…", group: "Format", shortcut: "Mod-Alt-s", keywords: "palette greek arrow emoji matrix cases sym", run: () => { editorBridge.view?.focus(); requestAnimationFrame(() => openMathPalette(null)); } },
    { id: "ins.fromlatex", label: "Convert selection from LaTeX", group: "Format", keywords: "tex2typst latex math", run: onView(convertLatexCommand) },
    { id: "ins.link", label: "Link", group: "Format", shortcut: "Mod-Shift-k", run: onView(md ? mdLink : insertLink) },
    { id: "ins.promote", label: "Promote heading", group: "Format", shortcut: "Mod-[", run: onView(md ? mdShallower : promoteHeading) },
    { id: "ins.demote", label: "Demote heading", group: "Format", shortcut: "Mod-]", run: onView(md ? mdDeeper : demoteHeading) },
    ...[1, 2, 3].map((n) => ({ id: `ins.h${n}`, label: `Heading ${n}`, group: "Format", shortcut: `Mod-Alt-${n}`, run: onView(md ? mdSetHeading(n) : setHeadingLevel(n)) })),

    ...SNIPPETS.map((s) => ({
      id: `snip.${s.label}`, label: `Insert ${s.label}`, group: "Snippets", keywords: s.detail,
      run: () => { const v = editorBridge.view; if (v) { v.focus(); import("@codemirror/autocomplete").then(({ snippet }) => snippet(s.template)(v, null, v.state.selection.main.from, v.state.selection.main.to)); } },
    })),
    { id: "snip.lorem", label: "Insert placeholder paragraph", group: "Snippets", keywords: "lorem", run: () => { const v = editorBridge.view; if (v) insertAtCursor(v, "#lorem(60)"); } },

    { id: "pv.zoomin", label: "Preview: zoom in", group: "Preview", run: () => { const z = usePreview.getState().zoomPercent / 100; ui.set("zoom", Math.min(3, Math.round((z + 0.25) * 4) / 4)); } },
    { id: "pv.zoomout", label: "Preview: zoom out", group: "Preview", run: () => { const z = usePreview.getState().zoomPercent / 100; ui.set("zoom", Math.max(0.25, Math.round((z - 0.25) * 4) / 4)); } },
    { id: "pv.fit", label: "Preview: fit width", group: "Preview", run: () => ui.set("zoom", "fit") },
    { id: "pv.present", label: "Preview: present (full screen)", group: "Preview", shortcut: "Shift-Alt-P", run: () => previewHandle.present?.() },
    { id: "pv.thumbs", label: "Preview: toggle page thumbnails", group: "Preview", run: () => usePreviewTools.getState().toggle("thumbnails") },
    { id: "pv.sync", label: "Preview: toggle synced scrolling", group: "Preview", run: () => usePreviewTools.getState().toggle("syncScroll") },
    { id: "pv.guides", label: "Preview: toggle margin guides", group: "Preview", run: () => usePreviewTools.getState().toggle("margins") },
    { id: "pv.night", label: ui.nightPages ? "Preview: bright pages" : "Preview: dim pages", group: "Preview", run: () => ui.set("nightPages", !ui.nightPages) },

    { id: "ex.pdf", label: "Export PDF", group: "Export", run: () => void exportPdf(ctx.projectId, ctx.projectName) },
    { id: "ex.zip", label: "Export ZIP", group: "Export", run: () => exportZip(ctx.projectId) },
    { id: "ex.png", label: "Export current page as PNG", group: "Export", run: () => void exportPng(ctx.projectName) },
    { id: "ex.dialog", label: "Export…", group: "Export", keywords: "pdf/a pdf/ua tagged page range png svg ppi", shortcut: "Mod-Shift-e", run: () => useExportDialog.getState().setOpen(true) },

    { id: "help.rebind", label: "Customize keyboard shortcuts", group: "Help", run: () => ws.setKeybindingsOpen(true) },
    { id: "help.keys", label: "Keyboard shortcuts", group: "Help", shortcut: "?", run: () => ws.setShortcutsOpen(true) },
    { id: "proj.versions", label: "Version history", group: "Project", run: () => ws.setVersionsOpen(true) },
    { id: "proj.agent", label: "Connect an AI agent (MCP)", group: "Project", keywords: "mcp claude cursor", run: () => ws.setConnectOpen(true) },
    ...(aiCheckAvailableNow() ? [{ id: "proj.aicheck", label: "AI check…", group: "Project", keywords: "ai detector zerogpt chatgpt generated gpt text", run: () => useAiCheck.getState().setOpen(true) }] : []),
    ...(active && isTypstPath(active) && active !== ctx.mainFile ? [{ id: "proj.main", label: `Set ${active} as main file`, group: "Project", run: () => void setMainFile(ctx.projectId, active) }] : []),

    { id: "proj.newnote", label: "New note (Markdown)", group: "Project", keywords: "notes markdown md text file create", run: () => { const taken = new Set([...getFiles(ctx.session.doc).keys(), ...getAssets(ctx.session.doc).keys(), ...getDirs(ctx.session.doc).keys()]); void createNote(ctx.projectId, "", taken); } },
    ...(md ? [{ id: "pv.follow", label: ui.followCursor ? "Preview: stop following the cursor" : "Preview: follow the cursor", group: "Preview", run: () => ui.set("followCursor", !ui.followCursor) }] : []),

    { id: "ui.theme", label: `Theme: switch to ${nextTheme[ui.theme]}`, group: "Interface", run: () => ui.setTheme(nextTheme[ui.theme]) },
    { id: "ui.toolbar", label: ui.toolbar ? "Hide formatting toolbar" : "Show formatting toolbar", group: "Interface", run: () => ui.set("toolbar", !ui.toolbar) },
    ...("keyboard" in navigator && "lock" in (navigator as unknown as { keyboard: object }).keyboard
      ? [{ id: "ui.focus", label: document.fullscreenElement ? "Leave focus mode" : "Focus mode (full screen, captures browser shortcuts)", group: "Interface", run: () => void toggleFocusMode() }] : []),
    { id: "ui.vim", label: ui.vim ? "Turn off Vim keybindings" : "Turn on Vim keybindings", group: "Interface", run: () => ui.set("vim", !ui.vim) },
    { id: "ui.wrap", label: ui.wrap ? "Turn off soft wrap" : "Turn on soft wrap", group: "Interface", run: () => ui.set("wrap", !ui.wrap) },
    { id: "ui.sidebar", label: "Toggle sidebar", group: "Interface", shortcut: "Mod-\\", run: () => ui.set("sidebarOpen", !ui.sidebarOpen) },
    { id: "ui.panel", label: "Toggle problems panel", group: "Interface", shortcut: "Mod-j", run: () => ui.set("panelOpen", !ui.panelOpen) },
    { id: "ui.fontup", label: "Editor font: larger", group: "Interface", run: () => ui.set("fontSize", Math.min(24, ui.fontSize + 1)) },
    { id: "ui.fontdown", label: "Editor font: smaller", group: "Interface", run: () => ui.set("fontSize", Math.max(10, ui.fontSize - 1)) },
  ];
  // what only makes sense for Typst sources (language server, structure, Typst syntax, the Typst preview) is not offered for notes and data files
  const typstOnly = new Set(["ed.sectionUp", "ed.sectionDown", "nav.def", "nav.refs", "ed.format", "ed.rename", "ed.fix", "ins.math", "ins.symbols", "ins.fromlatex", "snip.lorem"]);
  const proseKinds = typst || md;
  const scoped = typst ? list : list.filter((c) => {
    if (typstOnly.has(c.id) || c.group === "Snippets") return false;
    if (md && c.group === "Preview") return c.id === "pv.follow"; // the Typst preview is covered by the rendered note
    if (!proseKinds && c.group === "Format") return false;
    if (!md && (c.id === "ins.promote" || c.id === "ins.demote")) return false;
    return true;
  });
  // not offered at all: exports when a guest may not export, and, without edit rights, the commands that change the project
  const base = exportAllowedNow() ? scoped : scoped.filter((c) => c.group !== "Export");
  if (canEditNow()) return base;
  const edits = new Set(["ed.format", "ed.rename", "ed.fix", "ed.sectionUp", "ed.sectionDown", "proj.main"]);
  return base.filter((c) => !edits.has(c.id) && !["Format", "Snippets", "Insert"].includes(c.group));
}
