import { revertHunk, type AgentChange, type AgentHunk } from "@typst-collab/shared";

/**
 * Review of ONE agent session, built only from the agent's own change log (never from baseline → current, which would include
 * edits by people). Everything here is pure; Yjs application lives in revert.ts.
 */

const lineCount = (text: string, n?: number) => n ?? (text === "" ? 0 : text.split("\n").length);

/** All agent operations that concern one file, followed through moves; `path` is where the file is now (per the log). */
export interface FileGroup {
  path: string;
  /** First path the agent saw this file under (differs after moves). */
  origin: string;
  asset: boolean;
  changes: AgentChange[];
  added: number;
  removed: number;
  created: boolean;
  deleted: boolean;
}

export function groupChanges(changes: AgentChange[]): FileGroup[] {
  const byPath = new Map<string, FileGroup>();
  const order: FileGroup[] = [];
  for (const c of [...changes].sort((a, b) => a.id - b.id)) {
    let g = c.kind === "move" && c.fromPath ? byPath.get(c.fromPath) : byPath.get(c.path);
    if (!g) {
      g = { path: c.path, origin: c.fromPath ?? c.path, asset: c.kind.startsWith("asset"), changes: [], added: 0, removed: 0, created: false, deleted: false };
      order.push(g);
    }
    if (c.kind === "move" && c.fromPath) { byPath.delete(c.fromPath); g.path = c.path; }
    byPath.set(c.path, g);
    g.changes.push(c);
    if (c.kind === "edit") for (const h of c.hunks ?? []) { g.added += lineCount(h.newText, h.newLines); g.removed += lineCount(h.oldText, h.oldLines); }
    if (c.kind === "create") { g.created = true; g.deleted = false; g.added += lineCount(c.content ?? ""); }
    if (c.kind === "delete") { g.deleted = true; g.removed += lineCount(c.content ?? ""); }
  }
  return order.sort((a, b) => a.path.localeCompare(b.path));
}

/** Every edit hunk of a group in the order the agent applied them. */
export interface HunkRef { change: AgentChange; hunk: AgentHunk; index: number }
export const hunksOf = (g: FileGroup): HunkRef[] =>
  g.changes.flatMap((change) => (change.kind === "edit" ? (change.hunks ?? []).map((hunk) => ({ change, hunk, index: 0 })) : [])).map((r, index) => ({ ...r, index }));

export type HunkState =
  | { kind: "revertable"; line: number }   // its block is in the live text right now (1-based start line)
  | { kind: "superseded" }                  // a later agent hunk sits on top; reverting the later ones first frees it
  | { kind: "reverted" }                    // the old text is already back
  | { kind: "ambiguous" }                   // the block occurs several times with equally good context
  | { kind: "changed" };                    // someone edited inside it: no automatic revert

/**
 * State of every hunk against the live text. Simulates a full revert (last hunk first, like `revertChanges`) so a hunk the agent
 * itself rewrote later is "superseded", not "changed".
 */
export function hunkStates(text: string, refs: HunkRef[]): HunkState[] {
  const out: HunkState[] = refs.map(() => ({ kind: "changed" }));
  let sim = text;
  for (let i = refs.length - 1; i >= 0; i--) {
    const h = refs[i]!.hunk;
    const step = revertHunk(sim, h);
    if (step.ok) {
      sim = step.text;
      const direct = revertHunk(text, h);
      out[i] = direct.ok ? { kind: "revertable", line: direct.line } : { kind: "superseded" };
    } else out[i] = { kind: step.reason === "already-reverted" ? "reverted" : step.reason };
  }
  return out;
}

/** The single minimal replacement that turns `a` into `b` (they differ in one region at most for one hunk). */
export function minimalEdit(a: string, b: string): { from: number; to: number; insert: string } | null {
  if (a === b) return null;
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let e = 0;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  return { from: s, to: a.length - e, insert: b.slice(s, b.length - e) };
}

/** Lines around a located hunk for display: `before` / `after` come from the live text. */
export function contextAround(text: string, line: number, blockLines: number, n = 2): { before: string[]; after: string[]; firstLine: number } {
  const lines = text.split("\n");
  const start = line - 1;
  return { before: lines.slice(Math.max(0, start - n), start), after: lines.slice(start + blockLines, start + blockLines + n), firstLine: Math.max(1, line - n) };
}

export const blockOf = (text: string, n?: number) => (lineCount(text, n) === 0 ? [] : text.split("\n"));
