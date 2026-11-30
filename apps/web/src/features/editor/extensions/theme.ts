import { EditorView } from "@codemirror/view";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags as t } from "@lezer/highlight";
import { typstTags } from "codemirror-lang-typst/lezer";

/** Structural theme: every colour is a CSS variable so light/dark swap without reconfiguring. */
export const editorTheme = EditorView.theme({
  "&": { height: "100%", color: "var(--ink)", backgroundColor: "var(--paper)", fontSize: "var(--editor-size, 14px)" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "var(--font-mono)", lineHeight: "1.68", fontVariantLigatures: "contextual", overflow: "auto" },
  ".cm-content": { padding: "14px 0 40vh", caretColor: "var(--accent)" },
  ".cm-line": { padding: "0 20px 0 10px" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--accent)", borderLeftWidth: "2px", marginLeft: "-1px" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection": {
    backgroundColor: "color-mix(in oklch, var(--accent) 24%, transparent) !important",
  },
  ".cm-activeLine": { backgroundColor: "color-mix(in oklch, var(--accent) 5%, transparent)" },
  ".cm-gutters": { backgroundColor: "var(--paper)", color: "var(--ink-dim)", border: "none", paddingLeft: "4px" },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 6px 0 4px", minWidth: "0", fontSize: "0.82em", lineHeight: "2.049", fontVariantNumeric: "tabular-nums" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--ink-2)" },
  ".cm-foldGutter": { width: "14px" },
  ".cm-foldGutter .cm-gutterElement": { cursor: "pointer", color: "var(--ink-dim)", padding: "0", display: "grid", placeItems: "center", opacity: "0", transition: "color 120ms, opacity 120ms" },
  ".cm-gutters:hover .cm-foldGutter .cm-gutterElement, .cm-foldGutter .cm-gutterElement:focus-visible": { opacity: "1" },
  ".cm-foldGutter .cm-gutterElement:hover": { color: "var(--accent)" },
  ".cm-foldPlaceholder": { background: "var(--surface-2)", border: "1px solid var(--line)", color: "var(--ink-3)", borderRadius: "4px", padding: "0 6px", margin: "0 2px" },
  "&.cm-focused .cm-matchingBracket": { backgroundColor: "color-mix(in oklch, var(--accent) 22%, transparent)", outline: "1px solid var(--accent-line)", color: "inherit" },
  ".cm-nonmatchingBracket": { color: "var(--error)" },
  ".cm-selectionMatch": { backgroundColor: "color-mix(in oklch, var(--warn) 22%, transparent)", borderRadius: "2px" },
  // other matches: a warm wash with a hairline; the current one: accent, a ring, and it wins over everything else
  ".cm-searchMatch": { backgroundColor: "color-mix(in oklch, var(--warn) 30%, transparent)", outline: "none", boxShadow: "inset 0 0 0 1px color-mix(in oklch, var(--warn) 62%, transparent)", borderRadius: "2px" },
  ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "color-mix(in oklch, var(--accent) 46%, transparent)", boxShadow: "0 0 0 2px var(--accent), 0 1px 4px color-mix(in oklch, var(--accent) 45%, transparent)", color: "var(--ink)" },
  ".cm-snippetField": { backgroundColor: "color-mix(in oklch, var(--accent) 16%, transparent)", outline: "1px solid var(--accent-line)", borderRadius: "2px" },
  ".cm-panels": { backgroundColor: "var(--surface)", color: "var(--ink)", borderColor: "var(--line)" },
  ".cm-panels-top": { borderBottom: "1px solid var(--line)" },
  ".cm-panels-bottom": { borderTop: "1px solid var(--line)" },
  // CodeMirror's own form controls (go-to-line, the lint panel, anything not rebuilt in React): tokens, not "white"
  ".cm-textfield": { height: "28px", boxSizing: "border-box", padding: "0 9px", fontFamily: "var(--font-ui)", fontSize: "12.5px", color: "var(--ink)", backgroundColor: "var(--paper)", border: "1px solid var(--line)", borderRadius: "var(--r-sm)", outline: "none" },
  ".cm-textfield:focus": { borderColor: "var(--accent)", boxShadow: "0 0 0 3px color-mix(in oklch, var(--accent) 22%, transparent)" },
  ".cm-button": { height: "28px", padding: "0 12px", fontFamily: "var(--font-ui)", fontSize: "12.5px", color: "var(--ink)", backgroundColor: "var(--paper)", backgroundImage: "none", border: "1px solid var(--line)", borderRadius: "var(--r-sm)", cursor: "pointer" },
  ".cm-button:hover": { backgroundColor: "var(--surface-2)" },
  ".cm-button:active": { backgroundColor: "var(--surface-3)", backgroundImage: "none" },
  ".cm-button:focus-visible": { outline: "none", boxShadow: "var(--focus)" },
  // go-to-line (a CodeMirror dialog panel)
  ".cm-dialog": { padding: "7px 40px 7px 12px", fontFamily: "var(--font-ui)", fontSize: "12.5px", color: "var(--ink-2)", backgroundColor: "var(--surface)", boxShadow: "var(--shadow-1)" },
  ".cm-dialog form": { display: "flex", alignItems: "center", flexWrap: "wrap", gap: "8px" },
  ".cm-dialog label": { display: "inline-flex", alignItems: "center", gap: "8px", fontSize: "12.5px", color: "var(--ink-2)" },
  ".cm-dialog input.cm-textfield": { margin: "0", width: "120px" },
  ".cm-dialog button": { margin: "0" },
  ".cm-dialog-close": { top: "50%", right: "8px", transform: "translateY(-50%)", width: "24px", height: "24px", display: "grid", placeItems: "center", borderRadius: "var(--r-xs)", color: "var(--ink-3)", cursor: "pointer", fontSize: "16px", lineHeight: "1" },
  ".cm-dialog-close:hover": { backgroundColor: "var(--surface-2)", color: "var(--ink)" },
  ".cm-panel.cm-panel-lint": { fontFamily: "var(--font-ui)", fontSize: "12.5px" },
  ".cm-panel.cm-panel-lint ul": { backgroundColor: "var(--surface)", maxHeight: "180px" },
  ".cm-panel.cm-panel-lint ul [aria-selected]": { backgroundColor: "var(--accent-soft)", color: "var(--accent-strong)" },
  ".cm-panel.cm-panel-lint button[name=close]": { color: "var(--ink-3)", backgroundColor: "transparent" },
  ".cm-lintRange-active": { backgroundColor: "color-mix(in oklch, var(--warn) 24%, transparent)" },
  ".cm-vim-panel": { backgroundColor: "var(--surface)", color: "var(--ink)", borderTop: "1px solid var(--line)", fontFamily: "var(--font-mono)", fontSize: "12.5px", padding: "3px 12px" },
  ".cm-vim-panel input": { color: "var(--ink)", fontFamily: "var(--font-mono)", fontSize: "12.5px", backgroundColor: "transparent", caretColor: "var(--accent)" },
  ".cm-vim-panel span": { color: "var(--ink-3)" },
  ".cm-tooltip-section:not(:first-child)": { borderTopColor: "var(--line-soft)" },
  ".cm-lint-message, .cm-diagnosticText": { color: "inherit" },
  ".cm-tooltip": { border: "1px solid var(--line)", backgroundColor: "var(--overlay)", color: "var(--ink)", borderRadius: "var(--r-md)", boxShadow: "var(--shadow-3)", overflow: "hidden" },
  ".cm-tooltip .cm-tooltip-arrow:before, .cm-tooltip .cm-tooltip-arrow:after": { display: "none" },
  ".cm-tooltip-autocomplete > ul": { fontFamily: "var(--font-mono)", fontSize: "12.5px", maxHeight: "300px" },
  ".cm-tooltip-autocomplete > ul > li": { padding: "3px 10px 3px 6px", display: "flex", alignItems: "center", gap: "4px", lineHeight: "1.5" },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: "var(--accent-soft)", color: "var(--accent-strong)" },
  ".cm-completionLabel": { flex: "none" },
  ".cm-completionMatchedText": { textDecoration: "none", fontWeight: "700", color: "var(--accent)" },
  ".cm-completionDetail": { marginLeft: "auto", paddingLeft: "14px", fontStyle: "normal", color: "var(--ink-3)", fontFamily: "var(--font-ui)", fontSize: "11.5px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: "200px" },
  ".cm-completionInfo": { fontFamily: "var(--font-ui)", fontSize: "12.5px", padding: "8px 12px", maxWidth: "380px" },
  ".cm-completionIcon": { opacity: "0.8", width: "1.1em" },
  // LSP hover / completion docs are markdown from tinymist (base styles in editor.css): keep its headings at tooltip
  // scale (browser defaults made "Positional Parameters" a 2em h1) and long docs scrollable.
  ".cm-tooltip-hover .cm-lsp-documentation": { maxHeight: "360px", overflow: "auto" },
  ".cm-lsp-documentation h1, .cm-lsp-documentation h2, .cm-lsp-documentation h3, .cm-lsp-documentation h4": { fontSize: "11px", fontWeight: "650", letterSpacing: "0.04em", textTransform: "uppercase", color: "var(--ink-3)", margin: "10px 0 4px" },
  ".cm-lsp-documentation hr": { border: "0", borderTop: "1px solid var(--line)", margin: "8px 0" },
  ".cm-diagnostic": { fontFamily: "var(--font-ui)", fontSize: "12.5px", padding: "6px 10px", borderLeft: "0" },
  ".cm-diagnostic-error": { color: "var(--error)" },
  ".cm-diagnostic-warning": { color: "var(--warn)" },
  ".cm-lintRange-error": { backgroundImage: "none", textDecoration: "underline wavy var(--error)", textUnderlineOffset: "3px", textDecorationThickness: "1px" },
  ".cm-lintRange-warning": { backgroundImage: "none", textDecoration: "underline wavy var(--warn)", textUnderlineOffset: "3px", textDecorationThickness: "1px" },
  ".cm-lint-marker": { width: "0.85em", height: "0.85em" },
  ".cm-typ-math": { color: "var(--syn-math)" },
});

/** Syntax colours; the same palette colours embedded raw-block languages. */
const style = HighlightStyle.define([
  { tag: t.heading, color: "var(--syn-heading)", fontWeight: "650" },
  { tag: t.strong, fontWeight: "700" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.link, color: "var(--syn-link)", textDecoration: "underline", textUnderlineOffset: "2px" },
  { tag: t.monospace, color: "var(--syn-raw)" },
  { tag: [t.comment, t.lineComment, t.blockComment], color: "var(--syn-comment)", fontStyle: "italic" },
  { tag: [t.string, t.special(t.string), t.regexp], color: "var(--syn-string)" },
  { tag: [t.number, t.bool, t.null, t.atom], color: "var(--syn-number)" },
  { tag: [t.keyword, t.controlKeyword, t.definitionKeyword, t.moduleKeyword, t.operatorKeyword], color: "var(--syn-keyword)" },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.definition(t.function(t.variableName))], color: "var(--syn-function)" },
  { tag: [t.propertyName, t.attributeName], color: "var(--syn-function)" },
  { tag: [t.variableName, t.name], color: "var(--ink)" },
  { tag: [t.typeName, t.className, t.namespace], color: "var(--syn-function)" },
  { tag: t.escape, color: "var(--syn-escape)" },
  { tag: [t.operator, t.operatorKeyword], color: "var(--syn-operator)" },
  { tag: [t.punctuation, t.paren, t.brace, t.squareBracket, t.separator, t.bracket], color: "var(--ink-3)" },
  { tag: t.labelName, color: "var(--syn-label)" },
  // Markdown (lezer-markdown tags): marks recede, structure reads at a glance
  { tag: t.processingInstruction, color: "var(--ink-dim)" },
  { tag: t.quote, color: "var(--ink-2)" }, // lezer-markdown tags the whole block quote, so it is a tone, not a mark
  { tag: t.url, color: "var(--ink-3)" },
  { tag: t.strikethrough, textDecoration: "line-through", color: "var(--ink-3)" },
  { tag: t.contentSeparator, color: "var(--ink-dim)", fontWeight: "700" },
  { tag: typstTags.listMarker, color: "var(--accent)", fontWeight: "700" },
  { tag: typstTags.mathDelimiter, color: "var(--syn-math)", fontWeight: "700" },
  { tag: typstTags.interpolated, color: "var(--syn-keyword)" },
  { tag: t.invalid, color: "var(--error)", textDecoration: "underline wavy var(--error)" },
]);

export const typstHighlighting = syntaxHighlighting(style);
/** The same palette for every other language and for Markdown. */
export const generalHighlighting = typstHighlighting;
