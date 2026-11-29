import { Decoration, ViewPlugin, type DecorationSet, type EditorView, type ViewUpdate } from "@codemirror/view";
import { getIndentUnit, indentService, LanguageSupport, syntaxTree, type IndentContext } from "@codemirror/language";
import { EditorState, Prec, RangeSetBuilder, type Extension } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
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

const DELIMITED = new Set(["Args", "MathArgs", "Array", "Dict", "Parenthesized", "Params", "Destructuring", "MathDelimited", "CodeBlock", "ContentBlock"]);
const CLOSING: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
const delimited = (n: SyntaxNode | null): SyntaxNode | null => { for (let c = n; c; c = c.parent) if (DELIMITED.has(c.name)) return c; return null; };
/** Ends with its closing token, or (call args with trailing content blocks: `(..)[A][B]`) with a closed block. */
const isClosed = (n: SyntaxNode): boolean => {
  const last = n.lastChild;
  return !!last && (/^Right(Paren|Bracket|Brace)$/.test(last.name) || (DELIMITED.has(last.name) && isClosed(last)));
};

/**
 * codemirror-lang-typst 0.6 treats a call/block that closes exactly at the caret (`#f(x)|`, `#table(..)[A][B]|`) as
 * still open, so Enter after any complete call indented the next line (aligned to its first argument). When the
 * innermost construct before the caret is already closed, indent for the enclosing open one instead, or keep the
 * line's own indentation (null) at top level.
 */
const closedCallIndent = Prec.high(indentService.of((cx: IndentContext, pos: number) => {
  const state = cx.state;
  let probe = pos;
  while (probe > 0 && /[ \t]/.test(state.sliceDoc(probe - 1, probe))) probe--;
  const inner = delimited(syntaxTree(state).resolveInner(probe, -1));
  if (!inner || inner.to > probe || !isClosed(inner)) return undefined;
  for (let outer = delimited(inner.parent); outer; outer = delimited(outer.parent)) {
    if (outer.to <= probe && isClosed(outer)) continue;
    const close = CLOSING[state.sliceDoc(outer.from, outer.from + 1)];
    const closedHere = !!close && cx.textAfterPos(pos).trimStart().startsWith(close);
    return cx.lineIndent(outer.from) + (closedHere ? 0 : getIndentUnit(state));
  }
  return null;
}));

export const typstLanguage: Extension = [
  closedCallIndent,
  new LanguageSupport(base.language, support),
  typstHighlighting,
  mathTint,
  languageData,
];
