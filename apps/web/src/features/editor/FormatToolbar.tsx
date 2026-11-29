import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Asterisk, Bold, BookMarked, Brackets, CaseSensitive, Code2, Divide, Ellipsis, GalleryVertical, Heading, Highlighter, Image as ImageIcon, Italic, Library, Link2, List, ListOrdered, ListTree,
  Minus, Omega, Pi, Quote, Radical, SeparatorHorizontal, Sigma, Strikethrough, Subscript, Superscript, Table2, Tag, Underline, WrapText,
} from "lucide-react";
import type { EditorView } from "@codemirror/view";
import { Menu, type MenuItem } from "~/ui/Menu";
import { Tip } from "~/ui/Tooltip";
import { useWorkspace } from "~/features/workspace/store";
import { useToolDialog, type DialogKind } from "./toolbar/dialogStore";
import { editorBridge } from "./bridge";
import { useEditorStatus, type FormatState } from "./status";
import { bold, italic, inlineRaw, insertAtCursor, setHeadingLevel, toggleFunc, toggleLinePrefix, wrapBlock } from "./extensions/commands";
import { openMathPalette } from "~/features/math/MathPalette";
import "./toolbar.css";

type Run = (view: EditorView) => void;
interface Tool {
  id: string; label: string; shortcut?: string; icon: ReactNode;
  active?(f: FormatState): boolean;
  run?: Run;
  /** Opens an edit dialog (pre-filled when the caret is inside an existing construct). */
  dialog?: DialogKind;
  /** Dropdown entries; flattened into the overflow menu. */
  menu?(view: EditorView): MenuItem[];
}
interface Group { id: string; label: string; tools: Tool[] }

const sz = 16;
const t = (id: string, label: string, icon: ReactNode, run: Run, extra: Partial<Tool> = {}): Tool => ({ id, label, icon, run, ...extra });
const dlg = (id: DialogKind, label: string, icon: ReactNode, shortcut?: string): Tool => ({ id, label, icon, dialog: id, shortcut, active: (f) => f.construct === id || (id === "cite" && f.construct === "cite") });

const HEADINGS = [0, 1, 2, 3, 4, 5, 6];
const palette = (): Tool => t("palette", "Symbol palette", <Omega size={sz} />, () => openMathPalette(document.querySelector<HTMLElement>('.fmtbar button[aria-label="Symbol palette"]')), { shortcut: "Mod-Alt-s" });
const wrap = (name: string): Run => (v) => { toggleFunc(name)(v); };

const MARKUP: Group[] = [
  { id: "text", label: "Text", tools: [
    t("bold", "Bold", <Bold size={sz} />, (v) => bold(v), { shortcut: "Mod-b", active: (f) => f.bold }),
    t("italic", "Italic", <Italic size={sz} />, (v) => italic(v), { shortcut: "Mod-i", active: (f) => f.italic }),
    t("underline", "Underline", <Underline size={sz} />, wrap("underline"), { active: (f) => f.underline }),
    t("strike", "Strikethrough", <Strikethrough size={sz} />, wrap("strike"), { active: (f) => f.strike }),
    t("raw", "Inline code", <Code2 size={sz} />, (v) => inlineRaw(v), { shortcut: "Mod-e", active: (f) => f.raw }),
  ] },
  { id: "blocks", label: "Blocks", tools: [
    { id: "heading", label: "Heading level", icon: <Heading size={sz} />, shortcut: "Mod-Alt-1", active: (f) => f.heading > 0, menu: (v) => HEADINGS.map((n) => ({ id: `h${n}`, label: n === 0 ? "Body text" : `Heading ${n}`, shortcut: n ? `Mod-Alt-${n}` : "Mod-Alt-0", onSelect: () => { setHeadingLevel(n)(v); v.focus(); } })) },
    t("bullet", "Bulleted list", <List size={sz} />, (v) => toggleLinePrefix("- ")(v), { active: (f) => f.bullet }),
    t("numbered", "Numbered list", <ListOrdered size={sz} />, (v) => toggleLinePrefix("+ ")(v), { active: (f) => f.numbered }),
    t("quote", "Quote", <Quote size={sz} />, (v) => wrapBlock("#quote(block: true)[", "]", "Quoted text")(v), { active: (f) => f.quote }),
  ] },
  { id: "insert", label: "Insert", tools: [
    dlg("link", "Link", <Link2 size={sz} />, "Mod-Shift-k"),
    dlg("image", "Image", <ImageIcon size={sz} />),
    dlg("figure", "Figure with caption", <GalleryVertical size={sz} />),
    dlg("table", "Table", <Table2 size={sz} />),
    dlg("equation", "Equation", <Sigma size={sz} />, "Mod-Shift-m"),
    dlg("footnote", "Footnote", <Asterisk size={sz} />),
    dlg("cite", "Citation", <BookMarked size={sz} />),
    dlg("label", "Label and reference", <Tag size={sz} />),
    t("pagebreak", "Page break", <SeparatorHorizontal size={sz} />, (v) => insertAtCursor(v, "#pagebreak()\n")),
  ] },
  { id: "more", label: "More", tools: [
    t("sup", "Superscript", <Superscript size={sz} />, wrap("super")),
    t("sub", "Subscript", <Subscript size={sz} />, wrap("sub")),
    t("smallcaps", "Small caps", <CaseSensitive size={sz} />, wrap("smallcaps")),
    t("highlight", "Highlight", <Highlighter size={sz} />, wrap("highlight")),
    t("linebreak", "Line break", <WrapText size={sz} />, (v) => insertAtCursor(v, " \\\n")),
    t("rule", "Horizontal rule", <Minus size={sz} />, (v) => insertAtCursor(v, "#line(length: 100%)\n")),
    t("toc", "Table of contents", <ListTree size={sz} />, (v) => insertAtCursor(v, "#outline(indent: auto)\n")),
    t("bib", "Bibliography", <Library size={sz} />, (v) => insertAtCursor(v, '#bibliography("refs.bib")\n')),
    palette(),
  ] },
];

const GREEK = ["alpha", "beta", "gamma", "delta", "epsilon", "theta", "lambda", "mu", "pi", "sigma", "phi", "omega"];
const REL = [["≤", "lt.eq"], ["≥", "gt.eq"], ["≠", "eq.not"], ["≈", "approx"], ["→", "arrow.r"], ["⇒", "arrow.r.double"], ["∞", "infinity"], ["±", "plus.minus"], ["∈", "in"], ["∂", "partial"]] as const;

const MATH: Group[] = [
  { id: "structures", label: "Structures", tools: [
    t("frac", "Fraction", <Divide size={sz} />, (v) => insertAtCursor(v, "frac(a, b)", 5)),
    t("sqrt", "Square root", <Radical size={sz} />, (v) => insertAtCursor(v, "sqrt(x)", 5)),
    t("sum", "Sum", <Sigma size={sz} />, (v) => insertAtCursor(v, "sum_(i=1)^n ", 12)),
    t("int", "Integral", <span className="fmt-glyph">∫</span>, (v) => insertAtCursor(v, "integral_a^b f(x) dif x")),
    t("msup", "Superscript", <Superscript size={sz} />, (v) => insertAtCursor(v, "^()", 2)),
    t("msub", "Subscript", <Subscript size={sz} />, (v) => insertAtCursor(v, "_()", 2)),
    t("mat", "Matrix", <Brackets size={sz} />, (v) => insertAtCursor(v, "mat(\n  1, 0;\n  0, 1;\n)")),
  ] },
  { id: "symbols", label: "Symbols", tools: [
    palette(),
    { id: "greek", label: "Greek letters", icon: <Pi size={sz} />, menu: (v) => GREEK.map((g) => ({ id: g, label: g, onSelect: () => { insertAtCursor(v, g + " "); v.focus(); } })) },
    { id: "rel", label: "Symbols", icon: <span className="fmt-glyph">≤</span>, menu: (v) => REL.map(([g, n]) => ({ id: n, label: `${g}  ${n}`, onSelect: () => { insertAtCursor(v, n + " "); v.focus(); } })) },
    dlg("equation", "Equation editor", <Sigma size={sz} />),
  ] },
];

const BTN_W = 30;


/** Context-aware formatting bar: reflects the formatting at the caret and switches to math tools inside `$…$`. */
export function FormatToolbar() {
  const format = useEditorStatus((s) => s.format);
  const active = useWorkspace((s) => s.active);
  const bar = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1000);
  const [menu, setMenu] = useState<{ items: MenuItem[]; anchor: HTMLElement } | null>(null);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  const menuAnchor = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const el = bar.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const groups = format.mode === "math" ? MATH : MARKUP;
  // whole groups move into the overflow menu, last group first, so related buttons never split
  const { shown, hidden } = useMemo(() => {
    const room = width - 16 - 44 - (format.mode === "math" ? 56 : 0);
    let used = 0;
    const shown: Group[] = [], hidden: Group[] = [];
    for (const g of groups) {
      const w = g.tools.length * BTN_W + 10;
      if (hidden.length === 0 && used + w <= room) { shown.push(g); used += w; } else hidden.push(g);
    }
    if (shown.length === groups.length) return { shown, hidden };
    return { shown, hidden };
  }, [groups, width, format.mode]);

  const view = () => editorBridge.view;
  const exec = (tool: Tool, anchor?: HTMLElement | null) => {
    const v = view();
    if (!v) return;
    if (tool.dialog) { useToolDialog.getState().open(tool.dialog); return; }
    if (tool.menu) { menuAnchor.current = anchor ?? null; setMenu({ items: tool.menu(v), anchor: anchor! }); return; }
    tool.run?.(v);
    v.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const btns = [...(bar.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
    const i = btns.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "ArrowRight") { e.preventDefault(); btns[(i + 1) % btns.length]?.focus(); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); btns[(i - 1 + btns.length) % btns.length]?.focus(); }
    else if (e.key === "Home") { e.preventDefault(); btns[0]?.focus(); }
    else if (e.key === "End") { e.preventDefault(); btns[btns.length - 1]?.focus(); }
    else if (e.key === "Escape") editorBridge.focus();
  };

  const disabled = !active || !view();
  const btn = (tool: Tool, first: boolean) => {
    const on = tool.active?.(format) ?? false;
    return (
      <Tip key={tool.id} label={tool.dialog && on ? `Edit ${tool.label.toLowerCase()}` : tool.label} shortcut={tool.shortcut}>
        <button
          type="button" className={`icon-btn fmt-btn${on ? " is-on" : ""}`} aria-label={tool.label} aria-pressed={tool.active ? on : undefined}
          aria-haspopup={tool.menu ? "menu" : tool.dialog ? "dialog" : undefined} tabIndex={first ? 0 : -1} disabled={disabled}
          onMouseDown={(e) => e.preventDefault()} onClick={(e) => exec(tool, e.currentTarget)}
          onFocus={(e) => { bar.current?.querySelectorAll("button").forEach((b) => (b.tabIndex = b === e.currentTarget ? 0 : -1)); }}
        >{tool.icon}</button>
      </Tip>
    );
  };

  // One flat list: every hidden action is a direct entry, grouped under headings with dividers. Dropdowns are expanded.
  const overflowItems: MenuItem[] = useMemo(() => {
    const v = view();
    const out: MenuItem[] = [];
    hidden.forEach((g, gi) => {
      if (gi > 0) out.push({ separator: true });
      out.push({ heading: g.label });
      for (const tool of g.tools) {
        if (tool.menu && v) { for (const entry of tool.menu(v)) out.push(entry); continue; }
        out.push({
          id: tool.id, label: tool.label, icon: <span className="fmt-menu-icon">{tool.icon}</span>, shortcut: tool.shortcut,
          checked: tool.active?.(format) || undefined,
          onSelect: () => { const vv = view(); if (!vv) return; if (tool.dialog) useToolDialog.getState().open(tool.dialog); else { tool.run?.(vv); vv.focus(); } },
        });
      }
    });
    return out;
  }, [hidden, format]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="fmtbar" role="toolbar" aria-label="Formatting" aria-orientation="horizontal" ref={bar} onKeyDown={onKeyDown}>
      {format.mode === "math" && <span className="fmtbar__mode" aria-live="polite">Math</span>}
      {shown.map((g, gi) => (
        <div key={g.id} className="fmtbar__group" role="group" aria-label={g.label}>
          {gi > 0 && <span className="fmtbar__sep" aria-hidden="true" />}
          {g.tools.map((tool, ti) => btn(tool, gi === 0 && ti === 0))}
        </div>
      ))}
      {hidden.length > 0 && (
        <Tip label="More formatting">
          <button ref={moreRef} type="button" className="icon-btn fmt-btn" aria-label="More formatting" aria-haspopup="menu" aria-expanded={overflowOpen} tabIndex={-1} disabled={disabled} onMouseDown={(e) => e.preventDefault()} onClick={() => setOverflowOpen((o) => !o)}><Ellipsis size={sz} /></button>
        </Tip>
      )}
      <Menu open={overflowOpen} onClose={() => setOverflowOpen(false)} anchor={moreRef} placement="bottom-end" items={overflowItems} label="More formatting" />
      <Menu
        open={!!menu} onClose={() => setMenu(null)} items={menu?.items ?? []} label="Options"
        anchor={{ get current() { return menuAnchor.current; } } as React.RefObject<HTMLElement | null>}
      />
    </div>
  );
}
