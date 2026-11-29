import { Hash, Tag, Braces, FunctionSquare, Heading } from "lucide-react";
import { useLsp, type OutlineItem } from "~/features/editor/lsp/store";
import { useWorkspace } from "~/features/workspace/store";
import "./outline.css";

const ICON: Record<OutlineItem["kind"], typeof Hash> = { heading: Heading, function: FunctionSquare, variable: Braces, label: Tag, other: Hash };

export function OutlinePanel() {
  const { outline, outlineSource } = useLsp();
  const active = useWorkspace((s) => s.active);
  const goto = useWorkspace((s) => s.goto);
  const baseDepth = Math.min(0, ...outline.map((o) => o.depth));
  return (
    <div className="outline">
      <div className="outline__head"><h2 className="panel-title">Outline</h2>{outlineSource && <span className="outline__src">{outlineSource === "lsp" ? "from tinymist" : "from syntax"}</span>}</div>
      <div className="outline__list" role="tree" aria-label="Document outline">
        {!active && <p className="outline__empty">Open a file to see its structure.</p>}
        {active && outline.length === 0 && <p className="outline__empty">No headings or definitions yet. Start a line with <code>=</code> to add a heading.</p>}
        {active && outline.map((o, i) => {
          const Icon = ICON[o.kind];
          return (
            <button key={`${o.line}-${i}`} type="button" role="treeitem" className={`outline__item outline__item--${o.kind}`} style={{ paddingLeft: 10 + (o.depth - baseDepth) * 14 }} onClick={() => goto({ path: active, line: o.line, column: o.column })}>
              <Icon size={13} className="outline__icon" aria-hidden="true" />
              <span className="outline__name">{o.name}</span>
              <span className="outline__line tnum">{o.line}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
