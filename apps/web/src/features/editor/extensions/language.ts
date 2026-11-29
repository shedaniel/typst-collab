import { Decoration, ViewPlugin, type DecorationSet, type EditorView, type ViewUpdate } from "@codemirror/view";
import { LanguageSupport, syntaxTree } from "@codemirror/language";
import { EditorState, RangeSetBuilder, type Extension } from "@codemirror/state";
import { languages } from "@codemirror/language-data";
import { typst_lezer, typstLezerLinter } from "codemirror-lang-typst/lezer";
import { typstHighlighting } from "./theme";

/*
 * Typst grammar: `codemirror-lang-typst` (native Lezer port of typst-syntax, markup/math/code modes,
 * built-in completions, indentation, folding, list continuation). We drop its bundled syntax linter and
 * default highlight styles: diagnostics come from the compiler/LSP so there is exactly one source,
 * and colours come from our own palette.
 */
const base = typst_lezer({ codeLanguages: languages });
const support = (base.support as Extension[]).slice(2).filter((e) => e !== typstLezerLinter);

const mathMark = Decoration.mark({ class: "cm-typ-math" });

/** Tints the contents of `$ ... $` so math reads as its own mode. */
const mathTint = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = this.build(view); }
    update(u: ViewUpdate) { if (u.docChanged || u.viewportChanged) this.decorations = this.build(u.view); }
    build(view: EditorView): DecorationSet {
      const b = new RangeSetBuilder<Decoration>();
      for (const { from, to } of view.visibleRanges) {
        syntaxTree(view.state).iterate({ from, to, enter: (n) => { if (n.name === "Math") b.add(n.from, n.to, mathMark); } });
      }
      return b.finish();
    }
  },
  { decorations: (v) => v.decorations },
);

const languageData = EditorState.languageData.of(() => [{
  commentTokens: { line: "//", block: { open: "/*", close: "*/" } },
  closeBrackets: { brackets: ["(", "[", "{", '"', "$", "*", "_", "`"], before: ")]}:;,>$*_`\"" },
}]);

export const typstLanguage: Extension = [
  new LanguageSupport(base.language, support),
  typstHighlighting,
  mathTint,
  languageData,
];
