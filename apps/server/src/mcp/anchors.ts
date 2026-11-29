import type { MoveLinesResult, ThreadInfo } from "../context";
import type { McpDeps } from "./helpers";

const clip = (s: string, n = 120) => {
  const one = s.replace(/\s*\n\s*/g, " ⏎ ");
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
};
const who = (t: ThreadInfo) => `${t.kind} by ${t.author?.name ?? "unknown"}`;
const at = (t: ThreadInfo) => (t.range ? `${t.anchor.file}:${t.range.startLine}` : t.anchor.file);

async function snapshot(deps: McpDeps, projectId: string): Promise<Map<string, ThreadInfo>> {
  try {
    return new Map((await deps.ctx.store.listThreads(projectId)).map((t) => [t.id, t]));
  } catch {
    return new Map();
  }
}

/**
 * Describe what an operation did to open comment threads: anchored text deleted (orphaned) or changed, threads that moved with
 * their file / with moved lines. Returns "" when nothing was affected.
 */
export function describeAnchorChanges(
  before: Map<string, ThreadInfo>,
  after: Map<string, ThreadInfo>,
  opts: { moved?: Pick<MoveLinesResult, "reanchored" | "partial">; ignore?: string } = {},
): string {
  const lines: string[] = [];
  const moved = new Map((opts.moved?.reanchored ?? []).map((r) => [r.threadId, r]));
  const partial = new Set(opts.moved?.partial ?? []);
  for (const [id, b] of before) {
    if (id === opts.ignore) continue;
    const a = after.get(id);
    if (!a) continue;
    const m = moved.get(id);
    if (m) {
      lines.push(`↪ [${id}] ${who(a)}: re-anchored with the moved lines, ${m.from.file}:${m.from.line} → ${m.to.file}:${m.to.line}`);
      continue;
    }
    if (!b.orphaned && a.orphaned) {
      lines.push(`⚠ [${id}] ${who(b)} on ${at(b)}: its anchored text was deleted (last known quote: "${clip(b.range?.text || b.anchor.quote)}"). Re-attach it with reanchor_comment or resolve it.`);
      continue;
    }
    if (b.anchor.file !== a.anchor.file) {
      lines.push(`↪ [${id}] ${who(a)}: re-anchored with its file, ${at(b)} → ${at(a)}`);
      continue;
    }
    if (!a.orphaned && b.range && a.range && b.range.text !== a.range.text) {
      lines.push(`⚠ [${id}] ${who(b)} on ${at(a)}: anchored text changed from "${clip(b.range.text)}" to "${clip(a.range.text)}"${partial.has(id) ? " (it was only partly inside the moved lines)" : ""}`);
    } else if (partial.has(id)) {
      lines.push(`⚠ [${id}] ${who(a)} on ${at(a)}: only partly inside the moved lines; its anchor stayed at the old place. Check it with list_comments, reanchor_comment if needed.`);
    }
  }
  return lines.length ? `\n\nComment threads affected:\n${lines.join("\n")}` : "";
}

/** Run a write and append a report of affected comment anchors to its text result. */
export async function withAnchorReport(
  deps: McpDeps,
  projectId: string,
  fn: () => Promise<{ text: string; moved?: Pick<MoveLinesResult, "reanchored" | "partial">; ignore?: string }>,
): Promise<string> {
  const before = await snapshot(deps, projectId);
  const out = await fn();
  if (before.size === 0) return out.text;
  const after = await snapshot(deps, projectId);
  return out.text + describeAnchorChanges(before, after, { moved: out.moved, ignore: out.ignore });
}
