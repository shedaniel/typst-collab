import { detectLatex } from "~/features/math/latex";
import { looksTabular, parseDelimited } from "~/features/tables/tableModel";
import { looksLikeMarkdown } from "./markdown";

/**
 * What to do with a paste. Order matters: rich HTML from documents converts right away (with Undo/Plain text);
 * LaTeX, Markdown and spreadsheet data paste as-is and *offer* a conversion. Typst source, code and ordinary text are
 * never touched.
 */
export type PastePlan =
  | { kind: "html" }
  | { kind: "latex" }
  | { kind: "markdown" }
  | { kind: "table"; rows: string[][]; delimiter: "\t" | "," | ";" }
  | { kind: "plain" };

/** Typst source someone copied (from this or another project): never altered. */
export function looksLikeTypst(text: string): boolean {
  return /(^|\n)\s*#(set|show|let|import|include)\b/.test(text) || /#[a-z][\w-]*(\.[a-z][\w-]*)*[([]/.test(text) || /(^|\n)=+ \S/.test(text) || /<[a-z][\w:.-]*>\s*$/m.test(text);
}

/** Copied from a spreadsheet: HTML with a table, or TSV from the plain text. */
const fromSpreadsheet = (html: string) => /<table[\s>]/i.test(html) && /urn:schemas-microsoft-com:office:excel|google-sheets-html-origin|LibreOffice Calc|ProgId content=Excel|x:str|data-sheets-/i.test(html);

export function planPaste(plain: string, html: string, opts: { inMath: boolean; inCode: boolean }): PastePlan {
  if (opts.inCode) return { kind: "plain" };
  if (opts.inMath) return detectLatex(plain)?.kind === "math" ? { kind: "latex" } : { kind: "plain" };
  if (looksLikeTypst(plain)) return { kind: "plain" };
  if (plain && looksTabular(plain) && (fromSpreadsheet(html) || plain.includes("\t") || !html)) {
    const delimiter = plain.includes("\t") ? "\t" : (plain.split("\n")[0]!.match(/;/g)?.length ?? 0) > (plain.split("\n")[0]!.match(/,/g)?.length ?? 0) ? ";" : ",";
    const rows = parseDelimited(plain.replace(/\n$/, ""), delimiter);
    // a real grid: ≥2 rows with the same number (≥2) of cells; tab-indented code is not a table
    const n = rows[0]?.length ?? 0;
    const grid = rows.length >= 2 && n >= 2 && rows.every((r) => r.length === n) && !/(^|\n)\t/.test(plain) && !/[;{}]\s*(\n|$)/.test(plain.replace(/"[^"]*"/g, ""));
    if (grid) return { kind: "table", rows, delimiter };
  }
  const latex = detectLatex(plain);
  if (latex?.kind === "math") return { kind: "latex" };
  if (html && !fromSpreadsheet(html) && /<(p|h[1-6]|ul|ol|li|b|strong|i|em|u|s|a|table|blockquote|pre|br|span|div)[\s>]/i.test(html)) return { kind: "html" };
  if (!plain.trim()) return { kind: "plain" };
  if (latex) return { kind: "latex" };
  if (looksLikeMarkdown(plain)) return { kind: "markdown" };
  return { kind: "plain" };
}
