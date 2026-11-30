import { EditorSelection, type ChangeSpec } from "@codemirror/state";
import { EditorView, type Command } from "@codemirror/view";
import { indentMore } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { toggleWrap, tabIndent, insertAtCursor } from "~/features/editor/extensions/commands";
import { NO_FORMAT, type FormatState } from "~/features/editor/status";

/* Markdown versions of the writing commands. The same shortcuts the user configured for Typst (bold, italic, code, link, headings)
   drive these in a `.md` note, with Markdown syntax. */

export const mdBold: Command = toggleWrap("**");
export const mdItalic: Command = toggleWrap("_");
export const mdStrike: Command = toggleWrap("~~");
export const mdCode: Command = toggleWrap("`");

/** `[text](url)`: the selection becomes the text and the url is selected for typing; an existing `[x](y)` under the caret is left alone (caret goes to the url). */
export const mdLink: Command = (view) => {
  const { from, to } = view.state.selection.main;
  const text = view.state.sliceDoc(from, to);
  const url = "https://";
  const insert = `[${text || "text"}](${url})`;
  const urlFrom = from + 1 + (text || "text").length + 2;
  view.dispatch({
    changes: { from, to, insert },
    selection: EditorSelection.range(urlFrom, urlFrom + url.length),
    userEvent: "input.format", scrollIntoView: true,
  });
  return true;
};

const HEADING = /^(#{1,6})[ \t]+/;

const lineRange = (view: EditorView) => {
  const { state } = view;
  const seen = new Set<number>();
  const lines: ReturnType<typeof state.doc.line>[] = [];
  for (const r of state.selection.ranges) for (let pos = r.from; pos <= r.to;) { const l = state.doc.lineAt(pos); pos = l.to + 1; if (!seen.has(l.number)) { seen.add(l.number); lines.push(l); } }
  return lines;
};

/** Heading level for every selected line (0: back to body text). */
export const mdSetHeading = (level: number): Command => (view) => {
  const changes: ChangeSpec[] = [];
  for (const l of lineRange(view)) {
    const m = HEADING.exec(l.text);
    const len = m ? m[0].length : 0;
    changes.push({ from: l.from, to: l.from + len, insert: level > 0 ? "#".repeat(level) + " " : "" });
  }
  view.dispatch({ changes, userEvent: "input.format" });
  return true;
};

const shift = (delta: 1 | -1): Command => (view) => {
  const changes: ChangeSpec[] = [];
  for (const l of lineRange(view)) {
    const m = HEADING.exec(l.text);
    if (!m) continue;
    const level = m[1]!.length;
    if (delta === 1 && level < 6) changes.push({ from: l.from, insert: "#" });
    else if (delta === -1 && level > 1) changes.push({ from: l.from, to: l.from + 1 });
  }
  if (!changes.length) return false;
  view.dispatch({ changes, userEvent: "input.format" });
  return true;
};
export const mdDeeper = shift(1);
export const mdShallower = shift(-1);

const LIST_MARK = /^(\s*)(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/;

/** Add or remove a line prefix (`- `, `> `, `- [ ] `) on every non-empty selected line; numbered lists count up. */
const togglePrefix = (kind: "bullet" | "numbered" | "task" | "quote"): Command => (view) => {
  const lines = lineRange(view).filter((l) => l.text.trim());
  if (!lines.length) { insertAtCursor(view, kind === "quote" ? "> " : kind === "numbered" ? "1. " : kind === "task" ? "- [ ] " : "- "); return true; }
  const own = { bullet: /^(\s*)[-*+]\s+(?!\[[ xX]\])/, numbered: /^(\s*)\d+[.)]\s+/, task: /^(\s*)[-*+]\s+\[[ xX]\]\s+/, quote: /^(\s*)>\s?/ }[kind];
  const has = lines.every((l) => own.test(l.text));
  const changes: ChangeSpec[] = [];
  lines.forEach((l, i) => {
    const m = own.exec(l.text);
    const indent = /^\s*/.exec(l.text)![0].length;
    if (has && m) { changes.push({ from: l.from + m[1]!.length, to: l.from + m[0].length }); return; }
    const other = kind === "quote" ? /^(\s*)>\s?/.exec(l.text) : LIST_MARK.exec(l.text);
    const insert = kind === "quote" ? "> " : kind === "numbered" ? `${i + 1}. ` : kind === "task" ? "- [ ] " : "- ";
    changes.push({ from: l.from + indent, to: other ? l.from + other[0].length : l.from + indent, insert });
  });
  view.dispatch({ changes, userEvent: "input.format" });
  return true;
};
export const mdBullet = togglePrefix("bullet");
export const mdNumbered = togglePrefix("numbered");
export const mdTask = togglePrefix("task");
export const mdQuote = togglePrefix("quote");

/** A fenced code block around the selection (or an empty one with the caret inside). */
export const mdCodeBlock: Command = (view) => {
  const { from, to } = view.state.selection.main;
  const sel = view.state.sliceDoc(from, to);
  const atLineStart = from === view.state.doc.lineAt(from).from;
  const open = (atLineStart ? "" : "\n") + "```\n";
  view.dispatch({
    changes: { from, to, insert: `${open}${sel}\n\`\`\`\n` },
    selection: EditorSelection.range(from + open.length, from + open.length + sel.length),
    userEvent: "input.format", scrollIntoView: true,
  });
  return true;
};

export const mdRule: Command = (view) => { insertAtCursor(view, view.state.doc.lineAt(view.state.selection.main.head).text.trim() ? "\n\n---\n\n" : "---\n\n"); return true; };

/** A 2 x 2 table skeleton with the first header cell selected. */
export const mdTable: Command = (view) => {
  const sk = "| Column | Column |\n| ------ | ------ |\n| Cell   | Cell   |\n";
  const { from, to } = view.state.selection.main;
  const lead = from === view.state.doc.lineAt(from).from ? "" : "\n\n";
  view.dispatch({ changes: { from, to, insert: lead + sk }, selection: EditorSelection.range(from + lead.length + 2, from + lead.length + 8), userEvent: "input.format", scrollIntoView: true });
  return true;
};

/** Tab: indent a list item (so it nests), otherwise the usual tab stop / multi-line indent. */
export const mdTab: Command = (view) => {
  const line = view.state.doc.lineAt(view.state.selection.main.from);
  return LIST_MARK.test(line.text) ? indentMore(view) : tabIndent(view);
};

/** Formatting at the caret for the toolbar's pressed states. */
export function markdownFormatAt(state: import("@codemirror/state").EditorState, pos: number): FormatState {
  const f: FormatState = { ...NO_FORMAT };
  const line = state.doc.lineAt(pos).text;
  if (/^\s*[-*+]\s+/.test(line)) f.bullet = true;
  if (/^\s*\d+[.)]\s+/.test(line)) f.numbered = true;
  if (/^\s*>/.test(line)) f.quote = true;
  const h = HEADING.exec(line);
  if (h) f.heading = h[1]!.length;
  for (let n: { name: string; parent: unknown } | null = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent as typeof n) {
    switch (n.name) {
      case "StrongEmphasis": f.bold = true; break;
      case "Emphasis": f.italic = true; break;
      case "Strikethrough": f.strike = true; break;
      case "InlineCode": case "FencedCode": case "CodeBlock": f.raw = true; break;
      case "Link": case "URL": case "Autolink": f.link = true; break;
      default: break;
    }
  }
  return f;
}
