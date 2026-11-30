import { useRef, useState, type ReactNode } from "react";
import { Bold, Code2, Heading, Italic, Link2, List, ListChecks, ListOrdered, Minus, Quote, SquareCode, Strikethrough, Table2 } from "lucide-react";
import type { EditorView } from "@codemirror/view";
import { Menu, type MenuItem } from "~/ui/Menu";
import { Tip } from "~/ui/Tooltip";
import { keyOf } from "~/lib/keymap";
import { editorBridge } from "~/features/editor/bridge";
import { useEditorStatus, type FormatState } from "~/features/editor/status";
import "~/features/editor/toolbar.css";
import { mdBold, mdBullet, mdCode, mdCodeBlock, mdItalic, mdLink, mdNumbered, mdQuote, mdRule, mdSetHeading, mdStrike, mdTable, mdTask } from "./commands";

const sz = 16;
interface Tool { id: string; label: string; shortcut?: string; icon: ReactNode; run(v: EditorView): void; active?(f: FormatState): boolean }
const t = (id: string, label: string, icon: ReactNode, run: Tool["run"], extra: Partial<Tool> = {}): Tool => ({ id, label, icon, run, ...extra });

const GROUPS: { id: string; label: string; tools: Tool[] }[] = [
  { id: "text", label: "Text", tools: [
    t("bold", "Bold", <Bold size={sz} />, (v) => mdBold(v), { shortcut: keyOf("write.bold"), active: (f) => f.bold }),
    t("italic", "Italic", <Italic size={sz} />, (v) => mdItalic(v), { shortcut: keyOf("write.italic"), active: (f) => f.italic }),
    t("strike", "Strikethrough", <Strikethrough size={sz} />, (v) => mdStrike(v), { active: (f) => f.strike }),
    t("code", "Inline code", <Code2 size={sz} />, (v) => mdCode(v), { shortcut: keyOf("write.raw"), active: (f) => f.raw }),
  ] },
  { id: "blocks", label: "Blocks", tools: [
    t("heading", "Heading level", <Heading size={sz} />, () => undefined, { active: (f) => f.heading > 0 }),
    t("bullet", "Bulleted list", <List size={sz} />, (v) => mdBullet(v), { active: (f) => f.bullet }),
    t("numbered", "Numbered list", <ListOrdered size={sz} />, (v) => mdNumbered(v), { active: (f) => f.numbered }),
    t("task", "Task list", <ListChecks size={sz} />, (v) => mdTask(v)),
    t("quote", "Quote", <Quote size={sz} />, (v) => mdQuote(v), { active: (f) => f.quote }),
  ] },
  { id: "insert", label: "Insert", tools: [
    t("link", "Link", <Link2 size={sz} />, (v) => mdLink(v), { shortcut: keyOf("write.link"), active: (f) => f.link }),
    t("codeblock", "Code block", <SquareCode size={sz} />, (v) => mdCodeBlock(v)),
    t("table", "Table", <Table2 size={sz} />, (v) => mdTable(v)),
    t("rule", "Horizontal rule", <Minus size={sz} />, (v) => mdRule(v)),
  ] },
];

/** The formatting bar of a Markdown note: the same bar as the Typst one (look, keys, 44 px touch targets on phones), Markdown syntax. */
export function MarkdownToolbar() {
  const format = useEditorStatus((s) => s.format);
  const bar = useRef<HTMLDivElement>(null);
  const headingBtn = useRef<HTMLButtonElement | null>(null);
  const [headingOpen, setHeadingOpen] = useState(false);
  const view = () => editorBridge.view;
  const disabled = !view();

  const headingItems: MenuItem[] = [0, 1, 2, 3, 4, 5, 6].map((n) => ({
    id: `h${n}`, label: n === 0 ? "Body text" : `Heading ${n}`, shortcut: n ? `Mod-Alt-${n}` : "Mod-Alt-0", checked: format.heading === n || undefined,
    onSelect: () => { const v = view(); if (v) { mdSetHeading(n)(v); v.focus(); } },
  }));

  const onKeyDown = (e: React.KeyboardEvent) => {
    const btns = [...(bar.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
    const i = btns.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "ArrowRight") { e.preventDefault(); btns[(i + 1) % btns.length]?.focus(); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); btns[(i - 1 + btns.length) % btns.length]?.focus(); }
    else if (e.key === "Home") { e.preventDefault(); btns[0]?.focus(); }
    else if (e.key === "End") { e.preventDefault(); btns[btns.length - 1]?.focus(); }
    else if (e.key === "Escape") editorBridge.focus();
  };

  return (
    <div className="fmtbar fmtbar--md" role="toolbar" aria-label="Formatting" aria-orientation="horizontal" ref={bar} onKeyDown={onKeyDown}>
      {GROUPS.map((g, gi) => (
        <div key={g.id} className="fmtbar__group" role="group" aria-label={g.label}>
          {gi > 0 && <span className="fmtbar__sep" aria-hidden="true" />}
          {g.tools.map((tool, ti) => {
            const on = tool.active?.(format) ?? false;
            const isHeading = tool.id === "heading";
            return (
              <Tip key={tool.id} label={tool.label} shortcut={tool.shortcut}>
                <button
                  ref={isHeading ? headingBtn : undefined} type="button" className={`icon-btn fmt-btn${on ? " is-on" : ""}`} aria-label={tool.label} aria-pressed={tool.active ? on : undefined}
                  aria-haspopup={isHeading ? "menu" : undefined} aria-expanded={isHeading ? headingOpen : undefined} tabIndex={gi === 0 && ti === 0 ? 0 : -1} disabled={disabled}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => { if (isHeading) { setHeadingOpen((o) => !o); return; } const v = view(); if (v) { tool.run(v); v.focus(); } }}
                  onFocus={(e) => { bar.current?.querySelectorAll("button").forEach((b) => (b.tabIndex = b === e.currentTarget ? 0 : -1)); }}
                >{tool.icon}</button>
              </Tip>
            );
          })}
        </div>
      ))}
      <Menu open={headingOpen} onClose={() => setHeadingOpen(false)} anchor={headingBtn} placement="bottom-start" items={headingItems} label="Heading level" />
    </div>
  );
}
