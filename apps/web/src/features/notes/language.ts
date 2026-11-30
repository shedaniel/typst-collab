import { Compartment, type Extension } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { basename } from "@typst-collab/shared";
import { generalHighlighting } from "~/features/editor/extensions/theme";
import { fileKind } from "./kind";

/**
 * Languages other than Typst. Markdown is part of the editor (with the shared language data for fenced code blocks, loaded as a
 * block is edited). Everything else (`.json`, `.yml`, `.css`, …) is looked up in the language data and loaded in the background:
 * the editor opens at once and picks the highlighting up when the grammar arrives.
 */
export const languageCompartment = new Compartment();

/** GitHub-flavoured Markdown: tables, task lists, strikethrough, autolinks; list continuation on Enter comes with it. */
export const markdownSupport = (): Extension => markdown({ base: markdownLanguage, codeLanguages: languages, addKeymap: true });

/** The language extension to start a view with (Markdown now; anything else is added by `loadFileLanguage`). */
export function initialLanguage(path: string): Extension {
  return [languageCompartment.of(fileKind(path) === "markdown" ? markdownSupport() : []), generalHighlighting];
}

/** What the language data knows for this file name (null for plain text, `.csv`, `.bib` …). */
export const describeFile = (path: string): LanguageDescription | null => (fileKind(path) === "code" ? LanguageDescription.matchFilename(languages, basename(path)) : null);

/** Load the grammar for a non-Typst, non-Markdown file and switch the view to it. Resolves when done; never throws. */
export async function loadFileLanguage(view: EditorView, path: string, alive: () => boolean): Promise<void> {
  const d = describeFile(path);
  if (!d) return;
  try {
    const support = await d.load();
    if (alive()) view.dispatch({ effects: languageCompartment.reconfigure(support) });
  } catch { /* the file stays plain text */ }
}

/** A read-only view of a file (version diffs): the language it needs without any lazy loading. Typst files use the Typst grammar instead (see `typstLanguage`). */
export const staticLanguage = (path: string): Extension => [fileKind(path) === "markdown" ? markdownSupport() : [], generalHighlighting];
