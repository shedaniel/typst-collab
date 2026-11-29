import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { normalizePath, type ActivityEvent } from "@typst-collab/shared";
import { z } from "zod";
import type { ThreadInfo } from "../context";
import { lineOf } from "./excerpt";
import { withAnchorReport } from "./anchors";
import { announce, defineTool, isoTime, PROJECT_ARG, resolveProject, ToolError, type McpDeps } from "./helpers";

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const oneLine = (s: string) => s.replace(/\s*\n\s*/g, " ⏎ ");

export interface ThreadStats {
  count: number;
  last: { name: string; at: number } | null;
  /** Messages by others after the caller's last message (all of them if the caller never wrote in the thread). */
  newSinceMine: number;
  wroteHere: boolean;
  needsResponse: boolean;
  lastActivity: number;
}

/** Per-thread status relative to `me` (the calling identity's name). */
export function threadStats(t: ThreadInfo, me: string): ThreadStats {
  const msgs = t.messages;
  const last = msgs.at(-1);
  /** `me` is the agent's author id (accounts mode: `agent:<owner>:<name>`) or its name (`none` mode / authors without a stamped id). */
  const isMe = (a: { name?: string; authorId?: string } | null | undefined) => (a?.authorId ? a.authorId === me : a?.name === me);
  let mine = -1;
  msgs.forEach((m, i) => { if (isMe(m.author)) mine = i; });
  const newSinceMine = msgs.slice(mine + 1).filter((m) => !isMe(m.author)).length;
  const lastAuthor = last?.author ?? t.author;
  return {
    count: msgs.length,
    last: last ? { name: last.author?.name ?? "unknown", at: last.editedAt ?? last.createdAt } : null,
    newSinceMine,
    wroteHere: mine >= 0,
    needsResponse: !t.resolved && !isMe(lastAuthor),
    lastActivity: Math.max(t.createdAt, ...msgs.map((m) => m.editedAt ?? m.createdAt)),
  };
}

/** Compact, readable rendering of one thread for the agent (with status relative to `me` when given). */
export function formatThread(t: ThreadInfo, me?: string): string {
  const where = t.range && !t.orphaned
    ? `${t.anchor.file}:${t.range.startLine}${t.range.endLine !== t.range.startLine ? `-${t.range.endLine}` : ""}`
    : `${t.anchor.file} (anchor lost)`;
  const status = t.suggestion ? `suggestion ${t.suggestion.status}` : t.resolved ? "resolved" : "open";
  let meta = "";
  if (me !== undefined) {
    const st = threadStats(t, me);
    const parts = [`${st.count} msg${st.count === 1 ? "" : "s"}`];
    if (st.last) parts.push(`last: ${st.last.name} ${isoTime(st.last.at)}`);
    if (st.wroteHere && st.newSinceMine) parts.push(`${st.newSinceMine} new since your last message`);
    if (st.needsResponse) parts.push("needs your response");
    meta = ` · ${parts.join(" · ")}`;
  }
  const lines = [`[${t.id}] ${t.kind} · ${where} · ${status}${t.resolved && t.resolvedBy ? ` by ${t.resolvedBy.name}` : ""} · by ${t.author?.name ?? "unknown"} ${isoTime(t.createdAt)}${meta}`];
  if (t.orphaned) {
    lines.push(`  ⚠ anchor lost; last known quote: "${clip(oneLine(t.anchor.quote ?? ""), 300)}" (re-attach with reanchor_comment, or resolve it)`);
  }
  const quoted = t.orphaned ? "" : t.range ? t.range.text : t.anchor.quote;
  if (t.kind !== "pin" && quoted) lines.push(`  on: "${clip(oneLine(quoted), 300)}"`);
  if (t.suggestion) lines.push(`  replace with: ${t.suggestion.replacement ? `"${clip(oneLine(t.suggestion.replacement), 300)}"` : "(delete the text)"}`);
  t.messages.forEach((m, i) => lines.push(`  ${i === 0 ? "" : "↳ "}${m.author?.name ?? "unknown"}: ${clip(m.text, 2000).replace(/\n/g, "\n    ")}`));
  return lines.join("\n");
}

export function formatActivity(e: ActivityEvent): string {
  const who = e.actor?.name ?? "someone";
  const what = e.detail ?? "";
  return `${isoTime(e.at)}  ${e.kind.padEnd(13)} ${who}${e.path && !what.includes(e.path) ? `  ${e.path}` : ""}${what ? `  ${what}` : ""}${e.versionId ? `  (version ${e.versionId})` : ""}`;
}

/** Offset of the start of 1-based `line` in `text` (line may be lines.length + 1 for "end"). */
function lineStart(lines: string[], line: number): number {
  let o = 0;
  for (let i = 0; i < line - 1; i++) o += lines[i]!.length + 1;
  return o;
}

/** [from,to) for an anchor given by an exact quote (+occurrence) or by lines. */
export function anchorRange(content: string, file: string, a: { quote?: string; occurrence?: number; line?: number; startLine?: number; endLine?: number }) {
  const byQuote = a.quote !== undefined;
  const byLines = a.line !== undefined || a.startLine !== undefined || a.endLine !== undefined;
  if (byQuote === byLines) throw new ToolError("Give exactly one anchor: `quote`, or `line` / `startLine`+`endLine`.");
  if (byQuote) {
    if (!a.quote) throw new ToolError("`quote` must not be empty.");
    const hits: number[] = [];
    for (let i = content.indexOf(a.quote); i !== -1; i = content.indexOf(a.quote, i + 1)) hits.push(i);
    if (hits.length === 0) throw new ToolError(`The quote was not found in ${file}. It must match the file exactly (including whitespace); use read_file to copy it.`);
    if (hits.length > 1 && a.occurrence === undefined) {
      throw new ToolError(`The quote occurs ${hits.length} times in ${file} (lines ${hits.slice(0, 10).map((h) => lineOf(content, h)).join(", ")}). Quote more context or pass \`occurrence\`.`);
    }
    const at = hits[(a.occurrence ?? 1) - 1];
    if (at === undefined) throw new ToolError(`The quote occurs only ${hits.length} time${hits.length === 1 ? "" : "s"} in ${file}.`);
    return { from: at, to: at + a.quote.length };
  }
  const lines = content.split("\n");
  const start = a.startLine ?? a.line ?? a.endLine!;
  const end = a.endLine ?? (a.startLine !== undefined ? a.startLine : a.line!);
  if (end < start) throw new ToolError("`endLine` must be >= `startLine`.");
  if (start > lines.length) throw new ToolError(`${file} has only ${lines.length} lines.`);
  const last = Math.min(end, lines.length);
  return { from: lineStart(lines, start), to: lineStart(lines, last) + lines[last - 1]!.replace(/\r$/, "").length };
}

export function registerCommentTools(server: McpServer, deps: McpDeps): void {
  const { store } = deps.ctx;
  const project = z.string().describe(PROJECT_ARG);
  const threadId = z.string().describe("Thread id from list_comments (the part in [brackets]).");

  defineTool(server, "list_comments", {
    title: "List comments",
    description:
      "List review comments, suggestions (proposed replacements) and pins that collaborators left on the project's text, with where they are (`file:line`), the quoted text and the whole discussion. " +
      "Check this when you start working on a project and after humans have reviewed your changes: reply with reply_to_comment, apply requested changes with edit_file, then resolve_comment. " +
      "Each thread shows its message count, the last author and time, how many messages are new since YOUR last message, whether it needs your response, and `anchor lost` when its text was deleted. " +
      "For re-review use `needsResponse: true` (open threads whose last message is not yours) — the one-call answer to 'what do I need to look at'; `unreadOnly` (messages by others after your last one) and `since` narrow further.",
    inputSchema: {
      project,
      file: z.string().optional().describe("Only threads on this file."),
      includeResolved: z.boolean().optional().describe("Also list resolved threads and closed suggestions (default false)."),
      needsResponse: z.boolean().optional().describe("Only open threads whose last message is not by you."),
      unreadOnly: z.boolean().optional().describe("Only threads with messages by others after your last message in that thread."),
      since: z.union([z.string(), z.number()]).optional().describe("Only threads with activity after this time (ISO 8601 or epoch ms)."),
    },
    annotations: { readOnlyHint: true },
  }, async ({ project: ref, file, includeResolved, needsResponse, unreadOnly, since }) => {
    const p = await resolveProject(deps.ctx, ref);
    const me = deps.actor.authorId ?? deps.actor.name;
    let ts: number | undefined;
    if (since !== undefined) {
      ts = typeof since === "number" ? since : /^\d+$/.test(since) ? Number(since) : Date.parse(since);
      if (!Number.isFinite(ts)) throw new ToolError(`"since" must be an ISO 8601 time or epoch milliseconds (got ${JSON.stringify(since)}).`);
    }
    const all = await store.listThreads(p.id, { file, includeResolved });
    const threads = all.filter((t) => {
      const st = threadStats(t, me);
      return (!needsResponse || st.needsResponse) && (!unreadOnly || st.newSinceMine > 0) && (ts === undefined || st.lastActivity > ts);
    });
    const filters = [needsResponse && "needing your response", unreadOnly && "with new messages for you", ts !== undefined && `active since ${isoTime(ts)}`].filter(Boolean).join(", ");
    if (threads.length === 0) return `No ${includeResolved ? "" : "open "}comments${filters ? ` ${filters}` : ""}${file ? ` on ${file}` : ""} in "${p.name}"${all.length ? ` (${all.length} thread${all.length === 1 ? "" : "s"} in total)` : ""}.`;
    const need = threads.filter((t) => threadStats(t, me).needsResponse).length;
    const orphaned = threads.filter((t) => t.orphaned).length;
    const summary = [need && `${need} need${need === 1 ? "s" : ""} your response`, orphaned && `${orphaned} with lost anchor`].filter(Boolean).join(", ");
    return `${threads.length} thread${threads.length === 1 ? "" : "s"}${filters ? ` ${filters}` : ""} in "${p.name}"${summary ? ` (${summary})` : ""}; you are ${deps.actor.name}:\n\n${threads.map((t) => formatThread(t, me)).join("\n\n")}`;
  });

  defineTool(server, "add_comment", {
    title: "Add comment / suggestion / pin",
    description:
      "Leave a comment for the humans, anchored to text in a file. Anchor EITHER by `quote` (exact text from the file; must be unique, or pick one with `occurrence`) OR by lines (`line`, or `startLine`/`endLine`, 1-based inclusive). " +
      "`kind`: `comment` (default; needs `text`), `suggestion` (proposes replacing the anchored text with `replacement`, which a human can accept with one click; use it when you want a human to approve a change instead of editing directly), or `pin` (a point marker at the start of the anchor). " +
      "The anchor moves with later edits.",
    inputSchema: {
      project,
      file: z.string().describe("Text file, e.g. `main.typ`."),
      text: z.string().max(10_000).optional().describe("Comment text (light markdown: **bold**, `code`)."),
      kind: z.enum(["comment", "suggestion", "pin"]).optional().describe("Default `comment`."),
      quote: z.string().max(20_000).optional().describe("Exact text to anchor to (copy it from read_file)."),
      occurrence: z.number().int().min(1).optional().describe("Which occurrence of `quote` (1-based) when it appears several times."),
      line: z.number().int().min(1).optional().describe("Anchor to this whole line."),
      startLine: z.number().int().min(1).optional().describe("First line of the anchored range."),
      endLine: z.number().int().min(1).optional().describe("Last line of the anchored range (inclusive)."),
      replacement: z.string().optional().describe("For `suggestion`: the new text replacing the anchored text (\"\" deletes it)."),
    },
  }, async (a) => {
    const p = await resolveProject(deps.ctx, a.project);
    const file = normalizePath(a.file);
    const kind = a.kind ?? "comment";
    const content = await store.readText(p.id, file);
    if (content === null) throw new ToolError(`File "${file}" does not exist. Use list_files.`);
    if (kind === "comment" && !a.text?.trim()) throw new ToolError("A comment needs `text`.");
    if (kind === "suggestion" && a.replacement === undefined) throw new ToolError("A suggestion needs `replacement` (use \"\" to propose deleting the text).");
    const { from, to } = anchorRange(content, file, a);
    const t = await store.createThread(p.id, { kind, file, from, to, text: a.text, replacement: a.replacement }, deps.actor);
    announce(deps, p.id, file);
    return `Added ${kind} ${t.id}:\n${formatThread(t, deps.actor.authorId ?? deps.actor.name)}`;
  });

  defineTool(server, "reply_to_comment", {
    title: "Reply to comment",
    description: "Add a reply to a comment thread (e.g. answer a reviewer's question or say what you changed). Collaborators see it live.",
    inputSchema: { project, threadId, text: z.string().min(1).max(10_000).describe("Reply text.") },
  }, async ({ project: ref, threadId: id, text }) => {
    const p = await resolveProject(deps.ctx, ref);
    const t = await store.replyThread(p.id, id, text, deps.actor);
    announce(deps, p.id, t.anchor.file);
    return `Replied to ${id}:\n${formatThread(t, deps.actor.authorId ?? deps.actor.name)}`;
  });

  defineTool(server, "resolve_comment", {
    title: "Resolve comment",
    description: "Mark a comment thread as resolved (after addressing it), or reopen it with `resolved: false`.",
    inputSchema: { project, threadId, resolved: z.boolean().optional().describe("Default true; false reopens the thread.") },
  }, async ({ project: ref, threadId: id, resolved }) => {
    const p = await resolveProject(deps.ctx, ref);
    const t = await store.resolveThread(p.id, id, resolved ?? true, deps.actor);
    announce(deps, p.id, t.anchor.file);
    return `${resolved === false ? "Reopened" : "Resolved"} ${id}.`;
  });

  defineTool(server, "accept_suggestion", {
    title: "Accept suggestion",
    description: "Apply an open suggestion (replace the anchored text with its proposed replacement) and mark it accepted. Use list_comments to see open suggestions.",
    inputSchema: { project, threadId },
  }, async ({ project: ref, threadId: id }) => {
    const p = await resolveProject(deps.ctx, ref);
    return withAnchorReport(deps, p.id, async () => {
      const t = await store.acceptSuggestion(p.id, id, deps.actor);
      announce(deps, p.id, t.anchor.file);
      return { text: `Accepted suggestion ${id} in ${t.anchor.file}${t.range ? ` (now line ${t.range.startLine})` : ""}. Run compile to check the result.`, ignore: id };
    });
  });

  defineTool(server, "reanchor_comment", {
    title: "Re-anchor comment",
    description:
      "Attach an existing thread (comment, suggestion or pin) to new text: a `quote` (exact text, + `occurrence` if repeated) or a line range in `file` (any text file, so threads can follow text you moved). " +
      "Messages, author and resolved state are kept. Use it for threads shown as `anchor lost`, or after rewriting the passage a comment was about.",
    inputSchema: {
      project,
      threadId,
      file: z.string().describe("Text file the thread should point into."),
      quote: z.string().max(20_000).optional().describe("Exact text to anchor to."),
      occurrence: z.number().int().min(1).optional().describe("Which occurrence of `quote` (1-based)."),
      line: z.number().int().min(1).optional().describe("Anchor to this whole line."),
      startLine: z.number().int().min(1).optional(),
      endLine: z.number().int().min(1).optional(),
    },
  }, async ({ project: ref, threadId: id, file: f, ...a }) => {
    const p = await resolveProject(deps.ctx, ref);
    const file = normalizePath(f);
    const content = await store.readText(p.id, file);
    if (content === null) throw new ToolError(`File "${file}" does not exist. Use list_files.`);
    const { from, to } = anchorRange(content, file, a);
    const t = await store.reanchorThread(p.id, id, { file, from, to }, deps.actor);
    announce(deps, p.id, file);
    return `Re-anchored ${id}:\n${formatThread(t, deps.actor.authorId ?? deps.actor.name)}`;
  });

  defineTool(server, "get_activity", {
    title: "Recent activity",
    description:
      "Recent activity in the project, newest first: who edited which file (bursts aggregated as +added −removed characters), created/renamed/deleted files, uploads, versions, restores, comments, and agent sessions. " +
      "Useful to see what collaborators changed since you last looked.",
    inputSchema: { project, limit: z.number().int().min(1).max(200).optional().describe("Number of events (default 30).") },
    annotations: { readOnlyHint: true },
  }, async ({ project: ref, limit }) => {
    const p = await resolveProject(deps.ctx, ref);
    const events = await store.listActivity(p.id, { limit: limit ?? 30 });
    if (events.length === 0) return `No activity recorded in "${p.name}" yet.`;
    return events.map(formatActivity).join("\n");
  });
}
