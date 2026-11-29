import { snippet, type Completion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";

import { dropDuplicateSigil } from "../lsp/completionEdit";

export interface SnippetDef { label: string; template: string; detail: string; info?: string }

/** Authoring snippets. Tab moves between ${…} fields. Shown in completion and the palette. */
export const SNIPPETS: SnippetDef[] = [
  { label: "set page", detail: "page setup", template: '#set page(paper: "${a4}", margin: ${2.5cm})', info: "Paper size and margins" },
  { label: "set text", detail: "font & size", template: '#set text(font: "${Libertinus Serif}", size: ${11pt}, lang: "${en}")' },
  { label: "set par", detail: "paragraph", template: "#set par(justify: ${true}, leading: ${0.65em})" },
  { label: "set heading", detail: "numbering", template: '#set heading(numbering: "${1.1}")' },
  { label: "show rule", detail: "restyle an element", template: "#show ${heading}: it => {\n  ${}\n  it\n}" },
  { label: "let", detail: "binding", template: "#let ${name} = ${value}" },
  { label: "let function", detail: "function", template: "#let ${name}(${arg}) = {\n  ${}\n}" },
  { label: "import", detail: "from a file or package", template: '#import "${@preview/}": ${*}' },
  { label: "figure", detail: "figure with caption", template: '#figure(\n  image("images/${name}.png", width: 80%),\n  caption: [${Caption}],\n) <fig:${label}>' },
  { label: "image", detail: "image", template: '#image("${images/name.png}", width: ${100%})' },
  { label: "table", detail: "table", template: "#table(\n  columns: (${1fr}, ${1fr}),\n  [*${Header}*], [*${Header}*],\n  [${}], [${}],\n)" },
  { label: "grid", detail: "grid layout", template: "#grid(\n  columns: (${1fr}, ${1fr}),\n  gutter: ${12pt},\n  [${}], [${}],\n)" },
  { label: "columns", detail: "multi-column", template: "#columns(${2})[\n  ${}\n]" },
  { label: "equation", detail: "display math", template: "$ ${x} = ${} $" },
  { label: "cases", detail: "piecewise math", template: "$ ${f(x)} = cases(\n  ${} & \"if\" ${},\n  ${} & \"otherwise\"\n) $" },
  { label: "matrix", detail: "math matrix", template: "$ mat(\n  ${1}, ${2};\n  ${3}, ${4};\n) $" },
  { label: "bibliography", detail: "references", template: '#bibliography("${refs.bib}", style: "${ieee}")' },
  { label: "outline", detail: "table of contents", template: "#outline(indent: auto)" },
  { label: "for loop", detail: "loop", template: "#for ${item} in ${items} [\n  ${}\n]" },
  { label: "if", detail: "conditional", template: "#if ${cond} [\n  ${}\n] else [\n  ${}\n]" },
  { label: "pagebreak", detail: "new page", template: "#pagebreak()" },
  { label: "lorem", detail: "placeholder text", template: "#lorem(${50})" },
  { label: "link", detail: "hyperlink", template: '#link("${https://}")[${text}]' },
  { label: "footnote", detail: "footnote", template: "#footnote[${}]" },
  { label: "raw block", detail: "code block", template: "```${typ}\n${}\n```" },
];

/** Templates start with their own `#`; when the user already typed it (the match starts after it) it must not be typed twice. */
export const applySnippetTemplate = (template: string, before: string) => dropDuplicateSigil(before, template);

const completions: Completion[] = SNIPPETS.map((s) => ({
  label: s.label, detail: s.detail, info: s.info, type: "text", boost: -1,
  apply: (view, c, from, to) => snippet(applySnippetTemplate(s.template, from > 0 ? view.state.sliceDoc(from - 1, from) : ""))(view, c, from, to),
}));

/** Offered only right after `#` or at the start of a word, so it never shouts over normal prose. */
export function snippetSource(context: CompletionContext): CompletionResult | null {
  const word = context.matchBefore(/#?[a-z][a-z ]*$/i);
  if (!word || (word.from === word.to && !context.explicit)) return null;
  if (!word.text.startsWith("#") && !context.explicit) return null;
  return { from: word.text.startsWith("#") ? word.from + 1 : word.from, options: completions, validFor: /^[a-z ]*$/i };
}
