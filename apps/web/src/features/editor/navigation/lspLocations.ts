import { uriToPath } from "../lsp/uri";
import type { Loc } from "./symbols";

interface Pos { line: number; character: number }
interface Rng { start: Pos; end: Pos }
interface LocationLike { uri?: string; range?: Rng; targetUri?: string; targetRange?: Rng; targetSelectionRange?: Rng }

/**
 * `textDocument/definition` answers with a Location, a LocationLink, or an array of either (tinymist sends
 * LocationLink[]). Project files only: packages and anything else outside `/project/` are dropped.
 * `targetSelectionRange` is what to highlight (the label, the entry key); `targetRange` is the whole construct.
 */
export function normalizeLocations(res: unknown): Loc[] {
  const list = (Array.isArray(res) ? res : res ? [res] : []) as LocationLike[];
  const out: Loc[] = [];
  for (const l of list) {
    const uri = l.targetUri ?? l.uri;
    const sel = l.targetSelectionRange ?? l.targetRange ?? l.range;
    const full = l.targetRange ?? l.range;
    const path = uri ? uriToPath(uri) : null;
    if (!path || !sel) continue;
    const block = full && full.end.line > full.start.line ? { from: full.start.line + 1, to: full.end.character === 0 ? full.end.line : full.end.line + 1 } : undefined;
    out.push({ path, line: sel.start.line + 1, column: sel.start.character + 1, endLine: sel.end.line + 1, endColumn: sel.end.character + 1, block });
  }
  return out;
}
