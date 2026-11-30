import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AgentChange, AgentSessionSummary } from "@typst-collab/shared";
import { z } from "zod";
import { announce, defineTool, formatBytes, isoTime, PROJECT_ARG, resolveProject, ToolError, type McpDeps } from "./helpers";

export function formatChange(c: AgentChange): string {
  const head = `#${c.id}  ${isoTime(c.at)}  `;
  switch (c.kind) {
    case "edit": {
      const hs = (c.hunks ?? []).map((h) => `line ${h.newStart}: ${h.oldLines ? `−${h.oldLines}` : ""}${h.oldLines && h.newLines ? " " : ""}${h.newLines ? `+${h.newLines}` : ""}`);
      return `${head}edit ${c.path}  (${hs.slice(0, 8).join(", ")}${hs.length > 8 ? `, … ${hs.length - 8} more` : ""})`;
    }
    case "create": return `${head}create ${c.path}${c.content !== undefined ? `  (${c.content === "" ? 0 : c.content.split("\n").length} lines)` : ""}`;
    case "delete": return `${head}delete ${c.path}`;
    case "move": return `${head}move ${c.fromPath} → ${c.path}`;
    case "asset-put": return `${head}${c.previousAssetHash ? "replace" : "upload"} ${c.path}${c.size !== undefined ? `  (${formatBytes(c.size)})` : ""}`;
    case "asset-delete": return `${head}delete asset ${c.path}`;
  }
}

export function registerChangeTools(server: McpServer, deps: McpDeps): void {
  const { store } = deps.ctx;
  const project = z.string().describe(PROJECT_ARG);

  async function mySession(projectId: string): Promise<AgentSessionSummary | null> {
    return (await store.listAgentSessions(projectId)).find((s) => (s.actor.authorId ?? s.actor.name) === (deps.actor.authorId ?? deps.actor.name)) ?? null;
  }

  defineTool(server, "list_my_changes", {
    title: "List my changes",
    description:
      "Your own recorded changes in your current agent session on this project (one line per operation: edits with line ranges, created/deleted/moved files, uploads), oldest first. " +
      "Only what you did, not collaborators' edits. Undo any of them with undo_my_changes.",
    inputSchema: { project },
    annotations: { readOnlyHint: true },
  }, async ({ project: ref }) => {
    const p = await resolveProject(deps.ctx, ref);
    const s = await mySession(p.id);
    if (!s) return `You (${deps.actor.name}) have not changed "${p.name}" yet.`;
    const changes = await store.listAgentChanges(p.id, s.sessionId);
    const head = `Session ${s.sessionId} of ${deps.actor.name} since ${isoTime(s.startedAt)} (baseline version ${s.baselineVersionId}): ${changes.length} change${changes.length === 1 ? "" : "s"}.`;
    if (!changes.length) return `${head}\nNothing left to undo.`;
    return `${head}\n${changes.slice(-200).map(formatChange).join("\n")}${changes.length > 200 ? `\n(${changes.length - 200} older changes not shown)` : ""}`;
  });

  defineTool(server, "undo_my_changes", {
    title: "Undo my changes",
    description:
      "Revert some (`changeIds` from list_my_changes) or `all` of your recorded changes in the current session, newest first, in one step. " +
      "Collaborators' edits are kept; a change whose text was edited since is skipped and reported as a conflict.",
    inputSchema: {
      project,
      changeIds: z.array(z.number().int()).min(1).optional().describe("Change ids (the #N in list_my_changes)."),
      all: z.boolean().optional().describe("Undo every change of the session."),
    },
    annotations: { destructiveHint: true },
  }, async ({ project: ref, changeIds, all }) => {
    if (!all === !changeIds) throw new ToolError("Pass either `changeIds` or `all: true`.");
    const p = await resolveProject(deps.ctx, ref);
    const s = await mySession(p.id);
    if (!s) throw new ToolError(`You have no recorded changes in "${p.name}".`);
    const r = await store.undoAgentChanges(p.id, s.sessionId, all ? "all" : changeIds!, deps.actor);
    announce(deps, p.id);
    const lines = [`Reverted ${r.reverted.length} change${r.reverted.length === 1 ? "" : "s"}${r.reverted.length ? ` (#${r.reverted.join(", #")})` : ""}.`];
    for (const x of r.partial) lines.push(`Partly reverted #${x.id} ${x.path}: kept ${x.skipped.map((k) => `line ${k.newStart} (${k.reason})`).join(", ")}`);
    for (const x of r.conflicts) lines.push(`Not reverted #${x.id} ${x.kind} ${x.path}: ${x.reason}`);
    if (r.reverted.length || r.partial.length) lines.push("Run compile to check the result.");
    return lines.join("\n");
  });
}
