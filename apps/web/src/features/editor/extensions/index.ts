import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { EditorView, crosshairCursor, drawSelection, dropCursor, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers, rectangularSelection } from "@codemirror/view";
import { bracketMatching, foldGutter, foldKeymap, indentOnInput, indentUnit } from "@codemirror/language";
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, indentLess, toggleComment, moveLineUp, moveLineDown, copyLineDown, selectLine, selectParentSyntax, simplifySelection } from "@codemirror/commands";
import { gotoLine, highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { lintKeymap } from "@codemirror/lint";
import { yCollab, yUndoManagerKeymap } from "y-codemirror.next";
import type * as Y from "yjs";
import type { Awareness } from "y-protocols/awareness";
import { LSPPlugin, formatDocument, nextSignature, prevSignature, showSignatureHelp, hoverTooltips, signatureHelp } from "@codemirror/lsp-client";
import { editorTheme } from "./theme";
import { typstLanguage } from "./language";
import { bold, demoteHeading, inlineMath, inlineRaw, insertLink, italic, promoteHeading, setHeadingLevel, tabIndent } from "./commands";
import { goToDefinition } from "../navigation";
import { canEditNow, noteReadOnly, whenEditable } from "~/features/auth/access";
import { ySyncAnnotation } from "y-codemirror.next";
import { createFindPanel, findPanelKeymap, openFind } from "./findPanel";
import { typstServerCompletion } from "../lsp/completion";
import { snippetSource } from "./snippets";
import { diagnosticsMirror } from "./diagnosticsMirror";
import { statusPlugin } from "./statusPlugin";
import { mediaDrop } from "./mediaDrop";
import { flashExtension } from "./flash";
import { decorationsTheme, guidesCompartment, guidesExtension, rainbowCompartment, rainbowExtension, surroundHash, whitespaceCompartment, whitespaceExtension } from "./decorations";
import { modLinks } from "./modLinks";
import { structureExtension } from "~/features/structure/editorStructure";
import { lightbulb } from "./lightbulb";
import { peekDefinition } from "../PeekDefinition";
import { keyOf } from "~/lib/keymap";
import { useEditorStatus } from "../status";
import { spellExtension } from "~/features/spell/extension";
import { citationHover } from "~/features/bibliography/hover";
import { smartPaste } from "~/features/paste/extension";
import { symbolCompletionSource } from "~/features/math/completion";
import { openMathPaletteCommand } from "~/features/math/MathPalette";
import { commentsExtension } from "~/features/comments/extension";
import { authorshipExtension } from "~/features/authorship/extension";
import { spellOrQuickFix } from "../EditorContextMenu";
import { editorContextMenu } from "../EditorContextMenu";
import { findReferencesCommand, quickFixCommand, renameCommand } from "../lsp/features";
import type { LSPClient } from "@codemirror/lsp-client";
import { pathToUri } from "../lsp/uri";

export const wrapCompartment = new Compartment();
export const completionCompartment = new Compartment();
/** Read-only for viewers and commenters (and after the server refuses writes). */
export const readOnlyCompartment = new Compartment();
export const readOnlyExtension = (readOnly: boolean): Extension => (readOnly ? EditorState.readOnly.of(true) : []);
/** Whatever tries to change the text locally in a read-only project (toolbar dialogs, commands, paste, drops) is stopped and explained. */
const readOnlyGuard = EditorState.transactionFilter.of((tr) => {
  if (tr.docChanged && !tr.annotation(ySyncAnnotation) && !canEditNow()) { noteReadOnly("edit the text"); return []; }
  return tr;
});
export const vimCompartment = new Compartment();
export const lspUiCompartment = new Compartment();

/** Hover docs and signature help only make sense (and only stay quiet) while the server is connected. */
export const lspUiExtension = (ready: boolean): Extension => (ready ? [hoverTooltips(), signatureHelp()] : []);

const completionOptions = { activateOnTyping: true, icons: true, maxRenderedOptions: 60, tooltipClass: () => "cm-typst-completion" };

/** Completion from the language server when connected; the grammar's built-ins + snippets otherwise. */
export const completionExtension = (lspReady: boolean): Extension =>
  lspReady
    ? autocompletion({ ...completionOptions, override: [typstServerCompletion, snippetSource, symbolCompletionSource] })
    : [autocompletion(completionOptions), EditorState.languageData.of(() => [{ autocomplete: snippetSource }, { autocomplete: symbolCompletionSource }])];

export interface EditorBuild {
  path: string;
  ytext: Y.Text;
  awareness: Awareness;
  undoManager: Y.UndoManager;
  lsp: LSPClient | null;
  lspReady: boolean;
  wrap: boolean;
  vim: Extension | null;
  tabSize: number;
  rainbow: boolean;
  guides: boolean;
  whitespace: boolean;
}

export function buildExtensions(b: EditorBuild): Extension[] {
  return [
    // vim must precede the default keymaps so its bindings win in normal mode
    vimCompartment.of(b.vim ?? []),
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    foldGutter({ openText: "⌄", closedText: "›" }),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentUnit.of(" ".repeat(b.tabSize)),
    indentOnInput(),
    bracketMatching(),
    closeBrackets(),
    rectangularSelection(),
    crosshairCursor(),
    highlightActiveLine(),
    highlightSelectionMatches({ minSelectionLength: 3 }),
    search({ top: true, createPanel: createFindPanel }),
    readOnlyCompartment.of(readOnlyExtension(!canEditNow())),
    readOnlyGuard,
    completionCompartment.of(completionExtension(b.lspReady)),
    lspUiCompartment.of(lspUiExtension(b.lspReady)),
    wrapCompartment.of(b.wrap ? EditorView.lineWrapping : []),
    typstLanguage,
    editorTheme,
    yCollab(b.ytext, b.awareness, { undoManager: b.undoManager }),
    b.lsp ? b.lsp.plugin(pathToUri(b.path), "typst") : [],
    diagnosticsMirror(b.path),
    statusPlugin,
    smartPaste,
    mediaDrop,
    flashExtension,
    EditorView.scrollMargins.of(() => ({ top: useEditorStatus.getState().stickyHeight })),
    modLinks(b.path),
    structureExtension(b.path),
    decorationsTheme,
    surroundHash,
    rainbowCompartment.of(rainbowExtension(b.rainbow)),
    guidesCompartment.of(guidesExtension(b.guides)),
    whitespaceCompartment.of(whitespaceExtension(b.whitespace)),
    editorContextMenu,
    spellExtension(b.path),
    citationHover,
    commentsExtension({ path: b.path, ytext: b.ytext, undoManager: b.undoManager }),
    authorshipExtension(b.ytext),
    lightbulb,
    EditorView.contentAttributes.of({ "aria-label": `Editor: ${b.path}`, spellcheck: "false", autocorrect: "off", autocapitalize: "off" }),
    keymap.of([
      { key: keyOf("write.bold"), run: bold, preventDefault: true },
      { key: keyOf("write.italic"), run: italic, preventDefault: true },
      { key: keyOf("write.raw"), run: inlineRaw, preventDefault: true },
      { key: keyOf("write.math"), run: inlineMath, preventDefault: true },
      { key: keyOf("write.link"), run: insertLink, preventDefault: true },
      { key: keyOf("write.deeper"), run: demoteHeading, preventDefault: true },
      { key: keyOf("write.shallower"), run: promoteHeading, preventDefault: true },
      ...[1, 2, 3, 4, 5, 6].map((n) => ({ key: `Mod-Alt-${n}`, run: setHeadingLevel(n), preventDefault: true })),
      { key: "Mod-Alt-0", run: setHeadingLevel(0), preventDefault: true },
      { key: keyOf("write.comment"), run: whenEditable(toggleComment), preventDefault: true },
      { key: keyOf("write.symbols"), run: openMathPaletteCommand, preventDefault: true },
      { key: keyOf("edit.duplicate"), run: copyLineDown, preventDefault: true },
      { key: "Alt-ArrowUp", run: moveLineUp },
      { key: "Alt-ArrowDown", run: moveLineDown },
      { key: "Mod-l", run: selectLine },
      { key: "Ctrl-g", run: gotoLine, preventDefault: true },
      { key: "Mod-f", run: openFind, preventDefault: true },
      ...findPanelKeymap,
      { key: "Shift-Alt-ArrowRight", run: selectParentSyntax, preventDefault: true },
      { key: "Shift-Alt-ArrowLeft", run: simplifySelection, preventDefault: true },
      { key: keyOf("edit.format"), run: whenEditable(formatDocument), preventDefault: true },
      { key: keyOf("nav.definition"), run: goToDefinition, preventDefault: true },
      { key: keyOf("nav.peek"), run: peekDefinition, preventDefault: true },
      { key: keyOf("nav.references"), run: findReferencesCommand, preventDefault: true },
      { key: keyOf("edit.rename"), run: whenEditable(renameCommand), preventDefault: true },
      { key: keyOf("edit.quickfix"), run: spellOrQuickFix, preventDefault: true },
      { key: "Mod-Shift-Space", run: showSignatureHelp },
      { key: "Alt-]", run: nextSignature }, { key: "Alt-[", run: prevSignature },
      { key: "Tab", run: tabIndent }, { key: "Shift-Tab", run: indentLess },
    ]),
    keymap.of([...yUndoManagerKeymap, ...closeBracketsKeymap, ...completionKeymap, ...searchKeymap, ...foldKeymap, ...lintKeymap, ...defaultKeymap]),
  ];
}
