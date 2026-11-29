import { useMemo } from "react";
import { create } from "zustand";
import type { Diagnostic } from "@typst-collab/shared";
import { tidyNotFound } from "~/features/preview/fileErrors";

/**
 * Diagnostics for the project on screen. Every write names its project: results that arrive after the user
 * has moved to another project (late compile, reconnecting language server) are dropped, never merged.
 */
interface ProblemsState {
  projectId: string | null;
  /** From the in-browser compiler (preview). */
  compile: Diagnostic[];
  /** From tinymist, keyed by project path. */
  lsp: Record<string, Diagnostic[]>;
  /** Paths that exist right now; diagnostics for anything else are hidden. null = unknown yet. */
  existing: Set<string> | null;
  enter(projectId: string | null): void;
  setCompile(projectId: string, d: Diagnostic[]): void;
  setLsp(projectId: string, path: string, d: Diagnostic[]): void;
  clearLsp(projectId?: string): void;
  setExisting(paths: Set<string> | null): void;
}

export const useProblems = create<ProblemsState>((set, get) => ({
  projectId: null,
  compile: [],
  lsp: {},
  existing: null,
  enter: (projectId) => set({ projectId, compile: [], lsp: {}, existing: null }),
  setCompile: (projectId, compile) => { if (get().projectId === projectId) set({ compile }); },
  setLsp: (projectId, path, d) => {
    if (get().projectId !== projectId) return;
    set((s) => {
      const lsp = { ...s.lsp };
      if (d.length) lsp[path] = d.map(tidyNotFound); else delete lsp[path];
      return { lsp };
    });
  },
  clearLsp: (projectId) => { if (projectId === undefined || get().projectId === projectId) set({ lsp: {} }); },
  setExisting: (existing) => set({ existing }),
}));

/** Same problem from two sources: match on place + the first clause of the message (hints differ between them). */
const key = (d: Diagnostic) => `${d.file}:${d.line}:${d.severity}:${d.message.split(/[,\n]/)[0]!.trim().slice(0, 80)}`;
const rank = (d: Diagnostic) => (d.severity === "error" ? 0 : 1);

/** Compile errors and language-server diagnostics, de-duplicated, restricted to real files, errors first. */
export function mergeDiagnostics(compile: Diagnostic[], lsp: Record<string, Diagnostic[]>, existing: Set<string> | null = null): Diagnostic[] {
  const seen = new Set<string>();
  const out: Diagnostic[] = [];
  for (const d of [...Object.values(lsp).flat(), ...compile]) {
    if (existing && d.file && !existing.has(d.file)) continue;
    const k = key(d);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(d);
  }
  return out.sort((a, b) => rank(a) - rank(b) || (a.file ?? "").localeCompare(b.file ?? "") || a.line - b.line || a.column - b.column);
}

export function useDiagnostics(): Diagnostic[] {
  const compile = useProblems((s) => s.compile);
  const lsp = useProblems((s) => s.lsp);
  const existing = useProblems((s) => s.existing);
  return useMemo(() => mergeDiagnostics(compile, lsp, existing), [compile, lsp, existing]);
}

export function useFileDiagnostics(path: string | null): Diagnostic[] {
  const all = useDiagnostics();
  return useMemo(() => (path ? all.filter((d) => d.file === path) : []), [all, path]);
}
