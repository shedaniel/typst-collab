import { Decoration, EditorView, ViewPlugin, highlightWhitespace, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { Compartment, EditorState, RangeSetBuilder, type Extension } from "@codemirror/state";
import { syntaxTree } from "@codemirror/language";

const RAINBOW = 5;
const rainbow = Array.from({ length: RAINBOW }, (_, i) => Decoration.mark({ class: `cm-rb cm-rb-${i}` }));
const SKIP = new Set(["Str", "Raw", "LineComment", "BlockComment", "Escape", "Shorthand", "Label", "Ref"]);

/** Colours matching brackets by nesting depth, ignoring brackets in strings, raw text and comments. */
const rainbowBrackets = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = this.build(view); }
  update(u: ViewUpdate) { if (u.docChanged || u.viewportChanged || u.selectionSet) this.decorations = this.build(u.view); }
  build(view: EditorView): DecorationSet {
    const b = new RangeSetBuilder<Decoration>();
    const { state } = view;
    if (state.doc.length > 400_000) return Decoration.none;
    const tree = syntaxTree(state);
    const text = state.doc.toString();
    const vp = view.viewport;
    let depth = 0;
    for (let i = 0; i < vp.to; i++) {
      const c = text.charCodeAt(i);
      const open = c === 40 || c === 91 || c === 123, close = c === 41 || c === 93 || c === 125;
      if (!open && !close) continue;
      const n = tree.resolveInner(i, 1);
      if (SKIP.has(n.name) || SKIP.has(n.parent?.name ?? "")) continue;
      if (close) depth = Math.max(0, depth - 1);
      if (i >= vp.from) b.add(i, i + 1, rainbow[depth % RAINBOW]!);
      if (open) depth++;
    }
    return b.finish();
  }
}, { decorations: (v) => v.decorations });

const guideCache = new Map<string, Decoration>();
const guideLine = (cols: number) => {
  let d = guideCache.get(String(cols));
  if (!d) { d = Decoration.line({ class: "cm-indent-guide", attributes: { style: `--guide-w: ${cols}ch` } }); guideCache.set(String(cols), d); }
  return d;
};

/** Thin vertical guides at every indent step of leading whitespace. */
const indentGuides = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = this.build(view); }
  update(u: ViewUpdate) { if (u.docChanged || u.viewportChanged) this.decorations = this.build(u.view); }
  build(view: EditorView): DecorationSet {
    const b = new RangeSetBuilder<Decoration>();
    for (const { from, to } of view.visibleRanges) {
      for (let pos = from; pos <= to;) {
        const line = view.state.doc.lineAt(pos);
        const m = /^ +/.exec(line.text);
        if (m && m[0].length >= 2) b.add(line.from, line.from, guideLine(m[0].length));
        pos = line.to + 1;
      }
    }
    return b.finish();
  }
}, { decorations: (v) => v.decorations });

export const rainbowCompartment = new Compartment();
export const guidesCompartment = new Compartment();
export const whitespaceCompartment = new Compartment();

export const rainbowExtension = (on: boolean): Extension => (on ? rainbowBrackets : []);
export const guidesExtension = (on: boolean): Extension => (on ? indentGuides : []);
export const whitespaceExtension = (on: boolean): Extension => (on ? highlightWhitespace() : []);

/** `#` with a selection wraps it as `#[…]`; other wrappers come from closeBrackets. */
export const surroundHash: Extension = EditorView.inputHandler.of((view, from, to, text) => {
  if (text !== "#" || from === to) return false;
  const sel = view.state.sliceDoc(from, to);
  view.dispatch({ changes: { from, to, insert: `#[${sel}]` }, selection: { anchor: from + 2, head: from + 2 + sel.length }, userEvent: "input.format" });
  return true;
});

export const decorationsTheme = EditorView.baseTheme({
  ".cm-rb-0": { color: "var(--rb-0)" }, ".cm-rb-1": { color: "var(--rb-1)" }, ".cm-rb-2": { color: "var(--rb-2)" },
  ".cm-rb-3": { color: "var(--rb-3)" }, ".cm-rb-4": { color: "var(--rb-4)" },
  ".cm-indent-guide": { backgroundImage: "repeating-linear-gradient(to right, var(--line-soft) 0 1px, transparent 1px 2ch)", backgroundSize: "var(--guide-w) 100%", backgroundRepeat: "no-repeat", backgroundPosition: "10px 0" },
  ".cm-highlightSpace": { backgroundImage: "radial-gradient(circle at 50% 55%, var(--ink-faint) 11%, transparent 20%)" },
  ".cm-highlightTab": { backgroundImage: "none", opacity: "0.5" },
});

export { EditorState };
