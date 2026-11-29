import { useEffect, useRef } from "react";
import { create } from "zustand";
import type { Command } from "@codemirror/view";
import { getFiles } from "@typst-collab/shared";
import { Popover } from "~/ui/Popover";
import { currentSession } from "~/features/collab/current";
import { useWorkspace } from "~/features/workspace/store";
import { toast } from "~/lib/toasts";
import { resolveDefinition } from "./navigation";
import "./peek.css";

interface PeekState { at: { x: number; y: number } | null; path: string; startLine: number; lines: string[]; line: number; column: number; set(p: Partial<Omit<PeekState, "set">>): void }
const usePeek = create<PeekState>((set) => ({ at: null, path: "", startLine: 1, lines: [], line: 1, column: 1, set: (p) => set(p) }));

/** Alt-F12: show the definition under the caret in a small inline popup, without leaving the file. */
export const peekDefinition: Command = (view) => {
  const head = view.state.selection.main.head;
  const coords = view.coordsAtPos(head);
  void resolveDefinition(view, head).then((r) => {
    const loc = r.targets[0];
    if (!loc) { toast.info(r.sym ? `No definition found for ${r.sym.name}` : "No definition found"); return; }
    const s = currentSession.get();
    const text = loc.path === useWorkspace.getState().active ? view.state.doc.toString() : s ? getFiles(s.doc).get(loc.path)?.toString() : undefined;
    if (text == null) { toast.info("That definition is outside this project"); return; }
    const all = text.split("\n");
    // a whole bibliography entry (or any multi-line construct) is shown from its first line; otherwise some context above
    const whole = !!loc.block && loc.block.to - loc.block.from < 12;
    const start = whole ? loc.block!.from - 1 : Math.max(0, loc.line - 3);
    const end = whole ? loc.block!.to : start + 12;
    usePeek.getState().set({ at: { x: coords?.left ?? 240, y: (coords?.bottom ?? 200) + 6 }, path: loc.path, startLine: start + 1, lines: all.slice(start, end), line: loc.line, column: loc.column });
  });
  return true;
};

export function PeekDefinition() {
  const { at, path, startLine, lines, line, column, set } = usePeek();
  const goto = useWorkspace((s) => s.goto);
  const anchor = useRef<HTMLSpanElement>(null);
  useEffect(() => { if (at) anchor.current?.focus(); }, [at]);
  const close = () => set({ at: null });
  return (
    <Popover open={!!at} point={at ?? undefined} onClose={close} role="dialog" label="Definition" className="peek">
      <div className="peek__head"><code className="peek__path">{path}:{line}</code><button type="button" className="btn btn--sm" onClick={() => { close(); goto({ path, line, column }); }}>Open</button></div>
      <pre className="peek__code" tabIndex={0}>{lines.map((l, i) => <div key={i} className={`peek__line${startLine + i === line ? " is-target" : ""}`}><span className="peek__ln tnum">{startLine + i}</span>{l || " "}</div>)}</pre>
      <span ref={anchor} tabIndex={-1} />
    </Popover>
  );
}
