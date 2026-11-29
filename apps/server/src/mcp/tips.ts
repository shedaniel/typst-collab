export const SERVER_INSTRUCTIONS = `Typst Collab: collaborative Typst documents. Humans edit the same projects live in a browser, so every write you make appears for them immediately and you appear in their presence list (as an agent collaborator: named after your API token's label and working for the account that owns it, or after your client name on servers without accounts; you can only do what that account may do).
Workflow: list_projects / get_project -> read_file -> edit_file (small exact edits) or write_file (new files) -> compile (read the diagnostics) -> render_page (look at the result) -> repeat.
Prefer edit_file over rewriting whole files: it preserves collaborators' cursors and other people's concurrent changes. Re-read a file before editing it if some time has passed, since people may have changed it.
Line tools: replace_lines (with expectedFirstLine/expectedLastLine guards against stale line numbers), insert_text (afterLine/beforeLine/afterQuote, no need to quote the surroundings) and move_lines (cut lines and insert them elsewhere or into another/new file in one step, e.g. to move a figure into its own file). read_file with lineNumbers returns complete lines; anything cut is listed in a [cut] note.
Finding things in the PDF: locate (a label's kind, number, caption, page, definition file:line and the pages of its @refs) and document_outline (headings with numbering, page and file:line); then render_page that page.
Review: humans leave comments, suggestions and pins on the text. Call list_comments when you start on a project, and list_comments needsResponse:true to see exactly what still needs your answer (threads whose last message is not yours; each shows message count, last author/time and how many messages are new since yours). Answer with reply_to_comment, make the change, then resolve_comment (or accept_suggestion).
Comment anchors: writes report threads whose anchored text you changed or deleted ("Comment threads affected"); threads inside lines moved with move_lines, and on files moved with move_path, follow automatically. Re-attach a thread whose anchor was lost (list_comments shows "anchor lost; last known quote") with reanchor_comment. Use add_comment (kind "suggestion") to propose a change for a human to approve instead of editing directly. get_activity shows what collaborators did recently.
Your edits are tracked as an agent session: before your first write the server snapshots the project ("Before <your name>" version), and every change you make is recorded (only yours, not collaborators'), so humans can review exactly what you did, revert single hunks, or undo all of it. list_my_changes shows your recorded changes; undo_my_changes reverts some or all of them while keeping collaborators' edits. So work freely, but keep edits focused.
Typst syntax pitfalls: read the prompt "typst-authoring-tips".`;

export const AUTHORING_TIPS = `# Typst authoring cheat-sheet

## Modes
- Markup is the default. \`#\` switches to code for ONE expression: \`#let x = 1\`, \`#emph[text]\`, \`#image("a.png", width: 50%)\`.
- Inside code (function arguments, \`{ ... }\` blocks, after \`#let x =\`) never write \`#\` again; the error "the character \`#\` is not valid in code" means exactly that.
- \`[ ... ]\` is a content block (markup again), \`"..."\` is a string, \`( ... )\` groups arguments. \`#f(a)[b]\` is \`#f(a, [b])\`.
- Math lives in \`$ ... $\`. \`$x^2$\` is inline; \`$ x^2 $\` (spaces inside) is a display equation. Multi-letter words are identifiers (\`sum\`, \`alpha\`, \`arrow.r\`); put plain words in quotes: \`$x "if" y$\`. \`&\` aligns, \`\\\` breaks lines, \`mat(1, 2; 3, 4)\`, \`cases(...)\`, \`vec(a, b)\`, fractions \`a/b\` or \`frac(a, b)\`, \`sqrt(x)\`, \`integral_0^1\`, \`RR\`, \`dot\`, \`times\`. Label an equation: \`$ ... $ <eq:main>\` and cite with \`@eq:main\`.

## Markup
\`= H1\` \`== H2\`, \`*bold*\`, \`_italic_\`, \`- bullet\`, \`+ numbered\`, \`/ Term: description\`, \`\`inline code\`\`, fenced code with \`\`\`lang, \`<label>\`, \`@label\` (reference), \`//\` and \`/* */\` comments, \`\\\` forced line break, \`~\` non-breaking space.
Escape with a backslash: \`\\#\`, \`\\$\`, \`\\*\`, \`\\_\`, \`\\@\` (e-mail addresses!), \`\\<\`. \`snake_case\` in prose needs \`snake\\_case\` or backticks.

## Set and show
- \`#set page(paper: "a4", margin: 2cm, numbering: "1")\`, \`#set text(font: "Libertinus Serif", size: 11pt, lang: "en")\`, \`#set par(justify: true, leading: 0.65em)\`, \`#set heading(numbering: "1.1")\`.
- A \`#set\` applies from where it appears to the end of the enclosing scope (file or \`[ ]\` block): put document-wide rules at the top.
- \`#show heading: set text(navy)\`, \`#show "Typst": strong\`, \`#show link: underline\`, \`#show: my-template.with(title: [Report])\`.
- Lengths need units: \`11pt\`, \`2cm\`, \`1.5em\`, \`50%\`, \`1fr\`. A bare number or a string like \`"11pt"\` is an error.

## Code
\`#let f(x, y: 1) = [Value #(x + y)]\`, \`#let (a, b) = (1, 2)\`, arrays \`(1, 2)\`, dictionaries \`(key: 1)\`, empty dictionary \`(:)\`. \`#for x in (1, 2, 3) [item #x ]\`, \`#if n > 1 [many] else [one]\`.
\`#x.y\` and \`#x(...)\`/\`#x[...]\` directly after an expression continue it. To stop before a following \`(\`, \`[\` or \`.field\`, end the expression with \`;\`: \`#price;(net)\`.
Reading state needs a context: \`#context counter(page).display()\`, \`#context here().page()\`, \`query\`, \`measure\`, \`state.get()\`.

## Files, images, tables, bibliography
- \`#import "lib.typ": helper\`, \`#include "chapters/intro.typ"\`, \`#image("img/photo.png", width: 60%)\`. Paths are relative to the current file; a leading \`/\` means the project root. Files outside the project cannot be read.
- \`#figure(image("a.png"), caption: [A cat.]) <fig:cat>\` then \`@fig:cat\`.
- \`#table(columns: (1fr, auto), align: (left, right), table.header([*Name*], [*Qty*]), [Apples], [3], [Pears], [5])\`; merge cells with \`table.cell(colspan: 2)[...]\`. \`#grid\` is the borderless layout variant.
- \`#bibliography("refs.bib", style: "ieee")\`; cite with \`@key\` or \`#cite(<key>)\`.
- Layout helpers: \`#pagebreak()\`, \`#v(1em)\`, \`#h(1fr)\`, \`#align(center)[...]\`, \`#columns(2)[...]\`, \`#block\`, \`#box\`, \`#stack\`, \`#place\`.

## Fonts
Embedded and always available: "New Computer Modern" (default), "Libertinus Serif", "DejaVu Sans Mono". Upload custom fonts as assets under \`fonts/\` (ttf/otf). An unknown family only produces a warning and falls back.

## Packages (auto-downloaded; the exact version is required)
\`#import "@preview/cetz:0.3.4": canvas, draw\`. Popular: cetz (drawing), fletcher (diagrams), lilaq (plots), touying / polylux (slides), codly (code blocks), showybox (boxes), theorion / ctheorems (theorems), glossarium (glossary), hydra (running headers), cmarker (Markdown), mitex (LaTeX math), physica, unify.
Do not guess versions. If the import fails, the compile error says "package found, but version X does not exist (latest is Y)".

## Working with collaborators
- Read open review threads first: list_comments. Each shows \`file:line\`, the quoted text and the discussion. Reply (reply_to_comment), change the text (edit_file), then resolve_comment. Accept a human's suggestion with accept_suggestion.
- On re-review, \`list_comments needsResponse: true\` lists only threads waiting for you (\`N new since your last message\`); \`since\` limits to recent activity.
- Moving text: prefer move_lines over delete + re-insert, so comment threads move with the text. If a result reports \`its anchored text was deleted\`, re-attach the thread with reanchor_comment (or resolve it with a reply).
- To propose instead of edit, add_comment with kind "suggestion", the exact \`quote\` to replace and the \`replacement\`.
- Everything you change is recorded as an agent session with a baseline version ("Before <agent>"); humans can review and undo it, and see it in the activity feed (get_activity).

## Debugging loop
Fix the FIRST error first (later ones are often consequences), recompile, then render_page to check the layout visually. To check a particular figure or section, locate it (\`locate label: "fig:x"\` gives its page) and render that page.`;
