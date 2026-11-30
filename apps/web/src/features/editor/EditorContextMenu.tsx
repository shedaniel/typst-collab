import { create } from "zustand";
import { EditorView } from "@codemirror/view";
import { formatDocument } from "@codemirror/lsp-client";
import { goToDefinition } from "./navigation";
import { ContextMenu, type MenuItem } from "~/ui/Menu";
import { editorBridge } from "./bridge";
import { bold, italic, insertLink } from "./extensions/commands";
import { findReferencesCommand, quickFixCommand, renameCommand } from "./lsp/features";
import { toggleComment } from "@codemirror/commands";
import { whenEditable } from "~/features/auth/access";
import { useLsp } from "./lsp/store";
import { toast } from "~/lib/toasts";
import { ignoreHitOnce, replaceHit, spellHitAt, type SpellHit } from "~/features/spell/extension";
import { suggestFor } from "~/features/spell/client";
import { addToPersonal, addToProject, ignoreInFile } from "~/features/spell/dictionary";
import { currentSession } from "~/features/collab/current";
import { useWorkspace } from "~/features/workspace/store";
import type { Command } from "@codemirror/view";
import { commentCommand, pinCommand, suggestCommand } from "~/features/comments/extension";
import { convertLatexCommand } from "~/features/math/commands";
import { openMathPalette } from "~/features/math/MathPalette";
import { fileKind } from "~/features/notes/kind";
import { mdBold, mdCode, mdItalic, mdLink } from "~/features/notes/commands";

const useMenu = create<{ at: { x: number; y: number } | null; spell: { hit: SpellHit; suggestions: string[] } | null }>(() => ({ at: null, spell: null }));

/** Open the menu at a point, with spelling suggestions first when the word under it is flagged. */
async function openAt(view: EditorView, x: number, y: number, pos: number) {
  const hit = spellHitAt(view, pos);
  let spell: { hit: SpellHit; suggestions: string[] } | null = null;
  if (hit && hit.kind === "spelling") spell = { hit, suggestions: await suggestFor(hit.lang, hit.word) };
  else if (hit) spell = { hit, suggestions: [] };
  useMenu.setState({ at: { x, y }, spell });
}

/** Cmd/Ctrl-. : spelling fixes when the caret is on a flagged word, language-server quick fixes otherwise. */
export const spellOrQuickFix: Command = (view) => {
  const pos = view.state.selection.main.head;
  if (spellHitAt(view, pos)) { const c = view.coordsAtPos(pos); void openAt(view, c?.left ?? 200, (c?.bottom ?? 200) + 4, pos); return true; }
  if (fileKind(editorBridge.path ?? "") !== "typst") return false; // quick fixes come from the Typst language server
  return whenEditable(quickFixCommand)(view);
};

/** Right-click in the editor. Placing the caret under the pointer first (unless it is inside the selection). */
export const editorContextMenu = EditorView.domEventHandlers({
  contextmenu(e, view) {
    e.preventDefault();
    const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
    const sel = view.state.selection.main;
    if (pos != null && (pos < sel.from || pos > sel.to)) view.dispatch({ selection: { anchor: pos } });
    void openAt(view, e.clientX, e.clientY, pos ?? sel.head);
    return true;
  },
});

const afterFocus = (fn: () => void) => requestAnimationFrame(() => requestAnimationFrame(fn));

export function EditorContextMenu() {
  const at = useMenu((s) => s.at);
  const spell = useMenu((s) => s.spell);
  const lsp = useLsp((s) => s.status === "ready");
  const kind = fileKind(useWorkspace((s) => s.active) ?? "");
  const typst = kind === "typst", md = kind === "markdown";
  const close = () => { useMenu.setState({ at: null, spell: null }); requestAnimationFrame(() => editorBridge.focus()); };
  const view = () => editorBridge.view;
  const run = (cmd: (v: EditorView) => boolean) => () => { const v = view(); if (v) cmd(v); };
  const hasSel = !!view() && !view()!.state.selection.main.empty;

  const copy = async (cut: boolean) => {
    const v = view();
    if (!v) return;
    const { from, to } = v.state.selection.main;
    await navigator.clipboard?.writeText(v.state.sliceDoc(from, to));
    if (cut) v.dispatch({ changes: { from, to }, userEvent: "delete.cut" });
  };
  const paste = async () => {
    const v = view();
    if (!v) return;
    try { v.dispatch(v.state.replaceSelection(await navigator.clipboard.readText()), { userEvent: "input.paste", scrollIntoView: true }); }
    catch { toast.info("Paste with the keyboard", "The browser blocked clipboard access from the menu."); }
  };

  const spellItems = (): MenuItem[] => {
    if (!spell) return [];
    const { hit, suggestions } = spell;
    const v = view();
    const session = currentSession.get();
    const path = useWorkspace.getState().active;
    if (!v) return [];
    if (hit.kind !== "spelling") return [{ id: "fixw", needs: "edit", label: hit.kind === "repeat" ? "Remove repeated word" : "Remove extra space", onSelect: () => replaceHit(v, hit, hit.kind === "repeat" ? "" : ""), }, { id: "ign1", label: "Ignore once", onSelect: () => ignoreHitOnce(v, hit) }, { separator: true }];
    return [
      { heading: `“${hit.word}” may be misspelled` },
      ...(suggestions.length ? suggestions.map((s, i) => ({ id: `sg${i}`, needs: "edit" as const, label: s, onSelect: () => replaceHit(v, hit, s) })) : [{ id: "nosg", label: "No suggestions", disabled: true, onSelect: () => undefined }]),
      { separator: true },
      { id: "addp", needs: "edit", label: "Add to project dictionary", disabled: !session, onSelect: () => session && addToProject(session, hit.word) },
      { id: "addm", label: "Add to my dictionary", onSelect: () => addToPersonal(hit.word) },
      { id: "ign1", label: "Ignore once", onSelect: () => ignoreHitOnce(v, hit) },
      { id: "ignf", label: "Ignore all in this file", disabled: !path, onSelect: () => path && ignoreInFile(path, hit.word) },
      { separator: true },
    ];
  };

  return (
    <ContextMenu
      point={at} onClose={close}
      items={at ? [
        ...spellItems(),
        ...(typst ? [
          { id: "def", label: "Go to definition", shortcut: "F12", onSelect: run(goToDefinition) },
          { id: "refs", label: "Find references", shortcut: "Shift-F12", onSelect: run(findReferencesCommand) },
          { id: "rename", needs: "edit" as const, label: "Rename symbol", shortcut: "F2", disabled: !lsp, onSelect: run(renameCommand) },
          { id: "fix", needs: "edit" as const, label: "Quick fix", shortcut: "Mod-.", disabled: !lsp, onSelect: run(quickFixCommand) },
          { separator: true as const },
        ] : []),
        // after the menu has handed focus back to the editor, so the composer keeps it
        { id: "thread", needs: "comment", label: "Comment", shortcut: "Alt-m", onSelect: () => afterFocus(run(commentCommand)) },
        { id: "suggest", needs: "comment", label: "Suggest edit", shortcut: "Alt-Shift-s", onSelect: () => afterFocus(run(suggestCommand)) },
        { id: "pin", needs: "comment", label: "Drop pin here", hint: "or Alt-click a line number", onSelect: () => afterFocus(run(pinCommand)) },
        { separator: true },
        { id: "cut", needs: "edit", label: "Cut", shortcut: "Mod-x", disabled: !hasSel, onSelect: () => void copy(true) },
        { id: "copy", label: "Copy", shortcut: "Mod-c", disabled: !hasSel, onSelect: () => void copy(false) },
        { id: "paste", needs: "edit", label: "Paste", shortcut: "Mod-v", onSelect: () => void paste() },
        ...(typst || md ? [
          { separator: true as const },
          { id: "bold", needs: "edit" as const, label: "Bold", shortcut: "Mod-b", onSelect: run(md ? mdBold : bold) },
          { id: "italic", needs: "edit" as const, label: "Italic", shortcut: "Mod-i", onSelect: run(md ? mdItalic : italic) },
          ...(md ? [{ id: "code", needs: "edit" as const, label: "Inline code", shortcut: "Mod-e", onSelect: run(mdCode) }] : []),
          { id: "link", needs: "edit" as const, label: "Link", shortcut: "Mod-Shift-k", onSelect: run(md ? mdLink : insertLink) },
          { id: "comment", needs: "edit" as const, label: "Toggle comment", shortcut: "Mod-/", onSelect: run(toggleComment) },
        ] : []),
        ...(typst ? [
          { id: "symbols", needs: "edit" as const, label: "Insert symbol…", shortcut: "Mod-Alt-s", onSelect: () => requestAnimationFrame(() => openMathPalette(null)) },
          { id: "fromlatex", needs: "edit" as const, label: "Convert selection from LaTeX", disabled: !hasSel, onSelect: run(convertLatexCommand) },
          { separator: true as const },
          { id: "format", needs: "edit" as const, label: "Format document", shortcut: "Shift-Alt-f", disabled: !lsp, onSelect: run(formatDocument) },
        ] : []),
      ] : []}
    />
  );
}
