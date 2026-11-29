import { useEffect, useMemo, useState } from "react";
import { getFiles } from "@typst-collab/shared";
import type { CollabSession } from "~/features/collab/session";
import { scanFigures, scanTodos, summarizeLabels, type FigureInfo, type LabelSummary, type TodoInfo } from "./scan";

export interface ProjectScan { labels: LabelSummary[]; figures: FigureInfo[]; todos: TodoInfo[] }

/** Labels, figures and TODOs across every .typ file, rescanned (debounced) on any edit. */
export function useProjectScan(session: CollabSession): ProjectScan {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const files = getFiles(session.doc);
    let timer = 0;
    const bump = () => { window.clearTimeout(timer); timer = window.setTimeout(() => setVersion((v) => v + 1), 350); };
    files.observeDeep(bump);
    bump(); // updates that landed before we subscribed (another tab, a fast sync)
    return () => { window.clearTimeout(timer); files.unobserveDeep(bump); };
  }, [session]);

  return useMemo(() => {
    void version;
    const list: { path: string; text: string }[] = [];
    getFiles(session.doc).forEach((t, path) => { if (path.endsWith(".typ")) list.push({ path, text: t.toString() }); });
    list.sort((a, b) => a.path.localeCompare(b.path));
    return {
      labels: summarizeLabels(list),
      figures: list.flatMap((f) => scanFigures(f.path, f.text)),
      todos: list.flatMap((f) => scanTodos(f.path, f.text)),
    };
  }, [session, version]);
}
