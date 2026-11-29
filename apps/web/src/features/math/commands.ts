import type { Command, EditorView } from "@codemirror/view";
import { toast } from "~/lib/toasts";
import { convertLatexText, detectLatex, latexMathToTypst } from "./latex";
import { isMathAt } from "./insert";

/**
 * "Convert selection from LaTeX". Inside an equation only the math is converted (no extra `$`); elsewhere the selection
 * may be a formula, LaTeX with delimiters, or prose with embedded math. Without a selection the current line is used.
 */
export async function convertSelectionFromLatex(view: EditorView): Promise<boolean> {
  let { from, to } = view.state.selection.main;
  if (from === to) { const line = view.state.doc.lineAt(from); from = line.from; to = line.to; }
  const text = view.state.sliceDoc(from, to);
  if (!text.trim()) { toast.info("Select some LaTeX first", "For example \\frac{a}{b} or $\\alpha + \\beta$."); return false; }
  const inMath = isMathAt(view.state, from) && isMathAt(view.state, to);
  let out: string | null = null, failed = 0;
  if (inMath) {
    const r = await latexMathToTypst(text);
    if (r.error) failed = 1; else out = r.typst;
  } else {
    if (!detectLatex(text)) { toast.info("No LaTeX found in the selection", "Nothing was changed."); return false; }
    const r = await convertLatexText(text);
    failed = r.failed;
    if (r.converted) out = r.typst;
  }
  if (out == null) { toast.error("Couldn’t convert this LaTeX", "tex2typst could not read it; the text is unchanged."); return false; }
  // the document may have changed while the converter loaded
  if (view.state.sliceDoc(from, to) !== text) return false;
  view.dispatch({ changes: { from, to, insert: out }, selection: { anchor: from, head: from + out.length }, userEvent: "input.convert", scrollIntoView: true });
  view.focus();
  if (failed) toast.info(`Converted, ${failed} formula${failed === 1 ? "" : "s"} left as LaTeX`, "tex2typst could not read them.");
  return true;
}

export const convertLatexCommand: Command = (view) => { void convertSelectionFromLatex(view); return true; };
