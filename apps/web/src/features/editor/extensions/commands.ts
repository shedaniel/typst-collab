import { EditorSelection, type ChangeSpec } from "@codemirror/state";
import type { Command, EditorView } from "@codemirror/view";
import { indentMore } from "@codemirror/commands";

/** Wrap / unwrap the selection (or the word at the cursor) in a symmetric marker, e.g. `*` for bold. */
export const toggleWrap = (open: string, close = open): Command => (view) => {
  view.dispatch(view.state.changeByRange((range) => {
    const doc = view.state.doc;
    let { from, to } = range;
    if (range.empty) {
      const w = view.state.wordAt(from);
      if (w) { from = w.from; to = w.to; }
    }
    const before = doc.sliceString(Math.max(0, from - open.length), from);
    const after = doc.sliceString(to, Math.min(doc.length, to + close.length));
    if (before === open && after === close) {
      return {
        changes: [{ from: from - open.length, to: from }, { from: to, to: to + close.length }],
        range: EditorSelection.range(from - open.length, to - open.length),
      };
    }
    const inner = doc.sliceString(from, to);
    if (inner.startsWith(open) && inner.endsWith(close) && inner.length >= open.length + close.length) {
      return {
        changes: { from, to, insert: inner.slice(open.length, inner.length - close.length) },
        range: EditorSelection.range(from, to - open.length - close.length),
      };
    }
    if (from === to) {
      return { changes: { from, insert: open + close }, range: EditorSelection.cursor(from + open.length) };
    }
    return {
      changes: [{ from, insert: open }, { from: to, insert: close }],
      range: EditorSelection.range(from + open.length, to + open.length),
    };
  }), { userEvent: "input.format", scrollIntoView: true });
  return true;
};

export const bold = toggleWrap("*");
export const italic = toggleWrap("_");
export const inlineRaw = toggleWrap("`");
export const inlineMath = toggleWrap("$");

/** Cmd-Shift-K: turn the selection into `#link("…")[text]`. */
export const insertLink: Command = (view) => {
  const { from, to } = view.state.selection.main;
  const text = view.state.sliceDoc(from, to);
  const open = '#link("';
  const insert = `${open}https://")[${text || "text"}]`;
  const urlFrom = from + open.length;
  view.dispatch({
    changes: { from, to, insert },
    selection: EditorSelection.range(urlFrom + "https://".length, urlFrom + "https://".length),
    userEvent: "input.format", scrollIntoView: true,
  });
  return true;
};

const HEADING = /^(=+)(\s|$)/;

/** Promote/demote every heading line touched by the selection. Returns false when no heading is touched. */
export const shiftHeading = (delta: 1 | -1): Command => (view) => {
  const { state } = view;
  const changes: ChangeSpec[] = [];
  const seen = new Set<number>();
  for (const r of state.selection.ranges) {
    for (let pos = r.from; pos <= r.to;) {
      const line = state.doc.lineAt(pos);
      pos = line.to + 1;
      if (seen.has(line.from)) continue;
      seen.add(line.from);
      const m = HEADING.exec(line.text);
      if (!m) continue;
      const level = m[1]!.length;
      if (delta === 1) changes.push({ from: line.from, insert: "=" });
      else if (level > 1) changes.push({ from: line.from, to: line.from + 1 });
    }
  }
  if (!changes.length) return false;
  view.dispatch({ changes, userEvent: "input.format" });
  return true;
};

export const demoteHeading = shiftHeading(1);   // `=` -> `==` (deeper)
export const promoteHeading = shiftHeading(-1); // `==` -> `=`

/** Set (or add) a heading level on the current line. 0 turns it back into plain text. */
export const setHeadingLevel = (level: number): Command => (view) => {
  const changes: ChangeSpec[] = [];
  const seen = new Set<number>();
  for (const r of view.state.selection.ranges) {
    for (let pos = r.from; pos <= r.to;) {
      const line = view.state.doc.lineAt(pos);
      pos = line.to + 1;
      if (seen.has(line.from)) continue;
      seen.add(line.from);
      const m = HEADING.exec(line.text);
      const prefixLen = m ? m[0].length : 0;
      changes.push({ from: line.from, to: line.from + prefixLen, insert: level > 0 ? "=".repeat(level) + " " : "" });
    }
  }
  view.dispatch({ changes, userEvent: "input.format" });
  return true;
};

/** Tab: indent a multi-line selection or insert a tab stop; Shift-Tab is handled by indentLess. */
export const tabIndent: Command = (view) => {
  const { from, to } = view.state.selection.main;
  if (view.state.doc.lineAt(from).number !== view.state.doc.lineAt(to).number) return indentMore(view);
  view.dispatch(view.state.replaceSelection("  "), { userEvent: "input" });
  return true;
};

export function insertAtCursor(view: EditorView, text: string, cursorOffset?: number) {
  const { from, to } = view.state.selection.main;
  view.dispatch({
    changes: { from, to, insert: text },
    selection: EditorSelection.cursor(from + (cursorOffset ?? text.length)),
    userEvent: "input", scrollIntoView: true,
  });
  view.focus();
}

/** `#name[selection]` toggle for Typst functions like underline, strike, super, sub, smallcaps, highlight. */
export const toggleFunc = (name: string): Command => toggleWrap(`#${name}[`, "]");

/** Add or remove a list marker (`- ` or `+ `) on every selected line. */
export const toggleLinePrefix = (marker: string): Command => (view) => {
  const { state } = view;
  const changes: ChangeSpec[] = [];
  const lines = new Set<number>();
  for (const r of state.selection.ranges) for (let pos = r.from; pos <= r.to;) { const l = state.doc.lineAt(pos); lines.add(l.number); pos = l.to + 1; }
  const all = [...lines].map((n) => state.doc.line(n));
  const allHave = all.every((l) => l.text.trimStart().startsWith(marker));
  for (const l of all) {
    const indent = l.text.length - l.text.trimStart().length;
    if (allHave) changes.push({ from: l.from + indent, to: l.from + indent + marker.length });
    else if (l.text.trim()) changes.push({ from: l.from + indent, insert: marker });
  }
  view.dispatch({ changes, userEvent: "input.format" });
  return true;
};

/** Wrap the selection (or insert a skeleton) in a block like `#quote(block: true)[ … ]`. */
export const wrapBlock = (open: string, close: string, placeholder = ""): Command => (view) => {
  const { from, to } = view.state.selection.main;
  const sel = view.state.sliceDoc(from, to) || placeholder;
  view.dispatch({ changes: { from, to, insert: open + sel + close }, selection: EditorSelection.range(from + open.length, from + open.length + sel.length), userEvent: "input.format", scrollIntoView: true });
  return true;
};

export const insertText = (text: string, caret?: number): Command => (view) => { insertAtCursor(view, text, caret); return true; };
