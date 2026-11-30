import { useMemo } from "react";
import { useWorkspace } from "~/features/workspace/store";
import { useEditorStatus } from "~/features/editor/status";
import { useLsp } from "~/features/editor/lsp/store";
import { fileKind } from "./kind";

/** The Outline tab for a note: its Markdown headings (the structure panel's own tree is Typst-only: it moves sections by rewriting `=` markers). */
export function NotesOutline({ filter }: { filter: string }) {
  const active = useWorkspace((s) => s.active);
  const goto = useWorkspace((s) => s.goto);
  const outline = useLsp((s) => s.outline);
  const caret = useEditorStatus((s) => s.line);
  const q = filter.trim().toLowerCase();
  const kind = active ? fileKind(active) : null;
  const heads = useMemo(() => outline.filter((o) => o.kind === "heading"), [outline]);
  const rows = q ? heads.filter((h) => h.name.toLowerCase().includes(q)) : heads;
  const current = heads.reduce((acc, h, i) => (h.line <= caret ? i : acc), -1);
  const minDepth = Math.min(...heads.map((h) => h.depth), 6);

  if (!active) return <p className="st-empty">Open a file to see its structure.</p>;
  if (kind !== "markdown") return <p className="st-empty">The outline lists the headings of Typst and Markdown files.</p>;
  if (heads.length === 0) return <p className="st-empty">No headings yet. Start a line with <code>#</code> to add one.</p>;
  if (rows.length === 0) return <p className="st-empty">No heading matches “{filter}”.</p>;
  return (
    <div className="st-outline">
      <div className="st-tree" role="tree" aria-label="Headings">
        {rows.map((h) => {
          const isCur = heads.indexOf(h) === current;
          return (
            <div
              key={`${h.line}-${h.name}`} role="treeitem" aria-level={h.depth - minDepth + 1} aria-current={isCur ? "location" : undefined} tabIndex={0}
              className={`st-row${isCur ? " is-current" : ""}`} style={{ paddingLeft: 6 + (h.depth - minDepth) * 14 }}
              onClick={() => goto({ path: active, line: h.line, column: 1 })}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); goto({ path: active, line: h.line, column: 1 }); } }}
            >
              <span className="st-twisty st-twisty--leaf" aria-hidden="true" />
              <span className="st-level" aria-hidden="true">H{h.depth + 1}</span>
              <span className="st-title">{h.name}</span>
              <span className="st-line tnum">{h.line}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
