import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage } from "~/lib/api";
import { CompileError, type Snapshot } from "./compile";
import { runPageDiff, type PageDiff, type Progress } from "./run";

export type DiffState =
  | { phase: "idle" }
  | { phase: "running"; progress: Progress }
  | { phase: "done" }
  | { phase: "cancelled" }
  | { phase: "error"; side: "a" | "b" | null; message: string; where: string | null };

/** Drives one page diff at a time; owns (and frees) the page images. */
export function usePageDiff(projectId: string) {
  const [state, setState] = useState<DiffState>({ phase: "idle" });
  const [pages, setPages] = useState<PageDiff[]>([]);
  const ctrl = useRef<AbortController | null>(null);
  const owned = useRef<string[]>([]);

  const freeImages = () => { for (const u of owned.current) URL.revokeObjectURL(u); owned.current = []; };

  const cancel = useCallback(() => {
    if (!ctrl.current) return;
    ctrl.current.abort();
    ctrl.current = null;
    setState({ phase: "cancelled" });
  }, []);

  const start = useCallback(async (getA: () => Promise<Snapshot>, getB: () => Promise<Snapshot>) => {
    ctrl.current?.abort();
    const c = new AbortController();
    ctrl.current = c;
    freeImages();
    setPages([]);
    let side: "a" | "b" | null = null;
    setState({ phase: "running", progress: { step: "compile", side: "a" } });
    try {
      const [a, b] = await Promise.all([getA(), getB()]);
      await runPageDiff(projectId, a, b, {
        signal: c.signal,
        onProgress: (progress) => { if (progress.step === "compile") side = progress.side; else side = null; if (!c.signal.aborted) setState({ phase: "running", progress }); },
        onPage: (p) => {
          for (const im of [p.a, p.b]) if (im) owned.current.push(im.url);
          setPages((list) => [...list, p]);
        },
      });
      if (ctrl.current === c) { ctrl.current = null; setState({ phase: "done" }); }
    } catch (e) {
      if (c.signal.aborted || (e instanceof DOMException && e.name === "AbortError")) return;
      if (ctrl.current === c) ctrl.current = null;
      const d = e instanceof CompileError ? e.diagnostic : null;
      setState({ phase: "error", side, message: errorMessage(e), where: d?.file ? `${d.file}:${d.line}` : null });
    }
  }, [projectId]);

  // abort and free everything when the view goes away
  useEffect(() => () => { ctrl.current?.abort(); ctrl.current = null; freeImages(); }, []);

  return { state, pages, start, cancel };
}
