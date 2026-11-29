import { ChevronRight } from "lucide-react";
import { basename, dirname } from "@typst-collab/shared";
import { useEditorStatus } from "./status";
import { useLsp, type OutlineItem } from "./lsp/store";
import { useWorkspace } from "~/features/workspace/store";
import "./breadcrumbs.css";

/** The symbol chain (headings / definitions) containing line `line`, outermost first. */
export function chainAt(outline: OutlineItem[], line: number): OutlineItem[] {
  const chain: OutlineItem[] = [];
  for (const o of outline) {
    if (o.line > line) break;
    if (o.kind !== "heading" && o.kind !== "function") continue;
    while (chain.length && chain[chain.length - 1]!.depth >= o.depth) chain.pop();
    chain.push(o);
  }
  return chain;
}

/** Path and symbol breadcrumbs for the caret. Clicking a symbol opens the symbol picker (Cmd-Shift-O). */
export function Breadcrumbs() {
  const active = useWorkspace((s) => s.active);
  const line = useEditorStatus((s) => s.line);
  const outline = useLsp((s) => s.outline);
  const setQuick = useWorkspace((s) => s.setQuickOpen);
  if (!active) return null;
  const dir = dirname(active);
  const chain = chainAt(outline, line);
  return (
    <nav className="crumbs" aria-label="Location in document">
      {dir && dir.split("/").map((seg, i) => <span key={i} className="crumbs__seg crumbs__seg--dir">{seg}<ChevronRight size={11} aria-hidden="true" /></span>)}
      <span className="crumbs__seg crumbs__file">{basename(active)}</span>
      {chain.map((c, i) => (
        <span key={`${c.line}-${i}`} className="crumbs__seg">
          <ChevronRight size={11} aria-hidden="true" />
          <button type="button" className="crumbs__btn" onClick={() => setQuick("symbols")} title="Go to symbol…">{c.name}</button>
        </span>
      ))}
    </nav>
  );
}
