import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { normalizePath } from "@typst-collab/shared";
import { z } from "zod";
import type { LineEditResult, LinePosition } from "../context";
import { withAnchorReport } from "./anchors";
import { numbered, splitLines } from "./excerpt";
import { announce, defineTool, PATH_RULES, PROJECT_ARG, resolveProject, ToolError, type McpDeps } from "./helpers";

const POSITION_HELP =
  "Give exactly ONE position: `afterLine` (0 = top of file), `beforeLine`, `atStart`, `atEnd`, `afterQuote` or `beforeQuote` (exact text from the file; add `occurrence` if it appears several times).";

const positionShape = {
  afterLine: z.number().int().min(0).optional().describe("Insert after this line (0 = at the top)."),
  beforeLine: z.number().int().min(1).optional().describe("Insert before this line."),
  atStart: z.boolean().optional().describe("Insert at the top of the file."),
  atEnd: z.boolean().optional().describe("Insert at the end of the file."),
  afterQuote: z.string().min(1).optional().describe("Exact text in the target file to insert after."),
  beforeQuote: z.string().min(1).optional().describe("Exact text in the target file to insert before."),
  occurrence: z.number().int().min(1).optional().describe("Which occurrence of the quote (1-based) if it is not unique."),
};

const pick = (a: LinePosition): LinePosition => ({
  afterLine: a.afterLine, beforeLine: a.beforeLine, atStart: a.atStart || undefined, atEnd: a.atEnd || undefined,
  afterQuote: a.afterQuote, beforeQuote: a.beforeQuote, occurrence: a.occurrence,
});

/** Lines around the result so the agent can verify it without another read. */
async function context(deps: McpDeps, projectId: string, r: LineEditResult, pad = 1, max = 30): Promise<string> {
  const text = await deps.ctx.store.readText(projectId, r.path);
  if (text === null) return "";
  const lines = splitLines(text);
  if (r.endLine < r.startLine) return numbered(lines, Math.max(1, r.startLine - pad), Math.min(lines.length, r.startLine + pad - 1 + 1));
  const to = Math.min(r.endLine, r.startLine + max - 1);
  return numbered(lines, Math.max(1, r.startLine - pad), Math.min(lines.length, to + pad)) + (to < r.endLine ? `\n… (${r.endLine - to} more lines)` : "");
}

export function registerLineTools(server: McpServer, deps: McpDeps): void {
  const { store } = deps.ctx;
  const project = z.string().describe(PROJECT_ARG);

  defineTool(server, "replace_lines", {
    title: "Replace lines",
    description:
      "Replace lines `startLine`..`endLine` (1-based, inclusive, as shown by read_file with lineNumbers) with `newText` in one atomic step; `newText: \"\"` deletes the lines. " +
      "Line numbers shift when collaborators edit, so pass `expectedFirstLine` (and `expectedLastLine`): the current text of those lines (compared ignoring surrounding whitespace). " +
      "If they do not match, nothing is changed and the error shows the current lines. Prefer edit_file for small changes inside a line. The result lists comment threads whose text was changed or deleted.",
    inputSchema: {
      project,
      path: z.string().describe("File path."),
      startLine: z.number().int().min(1),
      endLine: z.number().int().min(1),
      newText: z.string().describe("Replacement lines (without a trailing newline; \"\" deletes the lines)."),
      expectedFirstLine: z.string().optional().describe("Current text of startLine (guard against stale line numbers)."),
      expectedLastLine: z.string().optional().describe("Current text of endLine."),
    },
    annotations: { destructiveHint: true },
  }, async ({ project: ref, path, ...input }) => {
    const p = await resolveProject(deps.ctx, ref);
    const target = normalizePath(path);
    return withAnchorReport(deps, p.id, async () => {
      let r: LineEditResult;
      try {
        r = await store.replaceLines(p.id, target, input, deps.actor);
      } catch (e) {
        const text = await store.readText(p.id, target).catch(() => null);
        if (text !== null && (e as { code?: string }).code === "conflict") {
          const lines = splitLines(text);
          throw new ToolError(`${(e as Error).message}\nCurrent lines ${input.startLine}-${input.endLine}:\n${numbered(lines, input.startLine, Math.min(input.endLine, input.startLine + 20))}`);
        }
        throw e;
      }
      announce(deps, p.id, target);
      const what = r.endLine < r.startLine ? `Deleted lines ${input.startLine}-${input.endLine}` : `Replaced lines ${input.startLine}-${input.endLine} with ${r.endLine - r.startLine + 1} line(s), now lines ${r.startLine}-${r.endLine}`;
      return { text: `${what} of ${target} (now ${r.lineCount} lines).\n${await context(deps, p.id, r)}` };
    });
  });

  defineTool(server, "insert_text", {
    title: "Insert text",
    description:
      `Insert text into a file without having to quote what is around it. ${POSITION_HELP} ` +
      "Line positions insert whole lines (a line break is added as needed); `afterQuote`/`beforeQuote` insert exactly at that character position (inline). " +
      "Concurrent edits by collaborators are preserved.",
    inputSchema: { project, path: z.string().describe("File path."), text: z.string().min(1).describe("Text to insert."), ...positionShape },
  }, async ({ project: ref, path, text, ...pos }) => {
    const p = await resolveProject(deps.ctx, ref);
    const target = normalizePath(path);
    return withAnchorReport(deps, p.id, async () => {
      const r = await store.insertText(p.id, target, { ...pick(pos), text }, deps.actor);
      announce(deps, p.id, target);
      return { text: `Inserted into ${target} at lines ${r.startLine}-${r.endLine} (now ${r.lineCount} lines).\n${await context(deps, p.id, r)}` };
    });
  });

  defineTool(server, "move_lines", {
    title: "Move lines",
    description:
      "Cut lines `startLine`..`endLine` of `fromPath` and insert them into `toPath` (the same or another file; created if it does not exist) in ONE atomic step, without pasting the text. " +
      `${POSITION_HELP} Positions refer to the target file as it is now (afterQuote/beforeQuote: after/before the line containing the quote). ` +
      "Blank lines stay tidy (no doubled blank lines at either end); `separate: true` ensures one blank line around the moved block. " +
      "Comment threads anchored inside the moved lines move with them (reported). Use it e.g. to move a figure into its own file and then `#include` it. " +
      `${PATH_RULES}`,
    inputSchema: {
      project,
      fromPath: z.string().describe("Source file."),
      startLine: z.number().int().min(1).describe("First line to move."),
      endLine: z.number().int().min(1).describe("Last line to move (inclusive)."),
      toPath: z.string().describe("Target file (may equal fromPath; created if missing)."),
      ...positionShape,
      separate: z.boolean().optional().describe("Ensure a blank line before and after the moved block."),
      expectedFirstLine: z.string().optional().describe("Current text of startLine (guard against stale line numbers)."),
    },
    annotations: { destructiveHint: true },
  }, async ({ project: ref, fromPath, startLine, endLine, toPath, separate, expectedFirstLine, ...pos }) => {
    const p = await resolveProject(deps.ctx, ref);
    const from = normalizePath(fromPath), to = normalizePath(toPath);
    if (expectedFirstLine !== undefined) {
      const cur = splitLines((await store.readText(p.id, from)) ?? "")[startLine - 1];
      if (cur === undefined || cur.trim() !== expectedFirstLine.trim()) {
        throw new ToolError(`expectedFirstLine guard failed: line ${startLine} of ${from} is now ${JSON.stringify(cur ?? "(no such line)")}. Nothing was moved; re-read the file.`);
      }
    }
    return withAnchorReport(deps, p.id, async () => {
      const m = await store.moveLines(p.id, { from, startLine, endLine, to, position: pick(pos), separate }, deps.actor);
      announce(deps, p.id, to);
      const where = m.to.path === from ? `lines ${m.to.startLine}-${m.to.endLine}` : `${m.to.path} lines ${m.to.startLine}-${m.to.endLine}${m.createdTarget ? " (new file)" : ""}`;
      return {
        text: `Moved ${m.lines} line(s) from ${from}:${startLine}-${endLine} to ${where}.\n${await context(deps, p.id, m.to)}`,
        moved: m,
      };
    });
  });
}
