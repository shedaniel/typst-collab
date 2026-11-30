import { extname, isTextPath } from "@typst-collab/shared";

/**
 * What an editable file is, which decides how the editor treats it:
 *  - `typst`: Typst sources (language server, completion, structure, Typst shortcuts, the Typst preview);
 *  - `markdown`: notes written in Markdown (Markdown language, toolbar and shortcuts, rendered preview);
 *  - `text`: plain `.txt` notes (spelling, no language);
 *  - `code`: everything else that is text (`.bib`, `.json`, `.yml`, `.csv`, …): the matching language when there is one, nothing Typst.
 */
export type FileKind = "typst" | "markdown" | "text" | "code";

export function fileKind(path: string): FileKind {
  const ext = extname(path);
  if (ext === "typ" || ext === "typc") return "typst";
  if (ext === "md" || ext === "markdown") return "markdown";
  if (ext === "txt") return "text";
  return "code";
}

export const isMarkdownPath = (path: string) => isTextPath(path) && fileKind(path) === "markdown";
/** Notes: prose files kept next to the Typst sources. Their words are left out of the document total unless asked for. */
export const isNotePath = (path: string) => { const k = fileKind(path); return isTextPath(path) && (k === "markdown" || k === "text"); };
