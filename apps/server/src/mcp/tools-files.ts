import { checkPattern, regexSearch } from "./regex-search";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { MAX_TEXT_BYTES, isTextPath, normalizePath, TEXT_EXTENSIONS } from "@typst-collab/shared";
import { z } from "zod";
import type { TextEdit } from "../context";
import { describeOccurrences, explainMissingText, lineOf, numbered, occurrences, splitLines } from "./excerpt";
import { withAnchorReport } from "./anchors";
import { announce, defineTool, formatBytes, formatTree, PATH_RULES, PROJECT_ARG, resolveProject, ToolError, type McpDeps } from "./helpers";
import { formatRead, READ_MAX_LINE } from "./read";
const MAX_EDIT_CONTEXT_LINES = 40;

export function registerFileTools(server: McpServer, deps: McpDeps): void {
  const { store } = deps.ctx;
  const project = z.string().describe(PROJECT_ARG);

  const textExtensions = [...TEXT_EXTENSIONS].map((e) => `.${e}`).join(" ");

  function requireTextPath(path: string): string {
    const normalized = normalizePath(path);
    if (!isTextPath(normalized)) {
      throw new ToolError(`"${normalized}" does not have a text extension (${textExtensions}). Binary files such as images and fonts are assets: use upload_asset.`);
    }
    return normalized;
  }

  async function loadText(projectId: string, path: string): Promise<string> {
    const text = await store.readText(projectId, normalizePath(path));
    if (text === null) throw new ToolError(`File "${path}" does not exist. Use list_files to see the project tree.`);
    return text;
  }

  defineTool(server, "list_files", {
    title: "List files",
    description: `List files, assets and directories of a project (recursively), optionally below a directory. ${PATH_RULES}`,
    inputSchema: { project, path: z.string().optional().describe("Only list entries inside this directory, e.g. `chapters`.") },
    annotations: { readOnlyHint: true },
  }, async ({ project: ref, path }) => {
    const p = await resolveProject(deps.ctx, ref);
    const prefix = path ? `${normalizePath(path)}/` : "";
    const entries = (await store.tree(p.id)).filter((e) => e.path.startsWith(prefix));
    if (prefix && entries.length === 0) throw new ToolError(`No entries below "${prefix}". Use list_files without a path to see everything.`);
    return formatTree(entries, { mainFile: p.mainFile });
  });

  defineTool(server, "read_file", {
    title: "Read text file",
    description:
      `Read a text file (.typ, .bib, .yml, .json, .csv, .md, ...). Returns the exact content so it can be used as \`oldText\` in edit_file or as a \`quote\`. ` +
      `Use \`startLine\`/\`endLine\` (1-based, inclusive) for big files and \`lineNumbers: true\` to get \`N | text\` rows (the \`N | \` prefix is not part of the file; everything after the first \`| \` is the exact, complete line). ` +
      `Lines are never shortened silently: a line longer than \`maxLineLength\` (default ${READ_MAX_LINE}) or output above ~200 KB is cut, and a \`[cut]\` note at the end says exactly what is missing and which startLine/startColumn returns it. ` +
      `\`startColumn\`/\`endColumn\` (1-based, inclusive) select part of each line (for very long lines). Binary assets cannot be read here (see read_asset). ${PATH_RULES}`,
    inputSchema: {
      project,
      path: z.string().describe("File path, e.g. `main.typ`."),
      startLine: z.number().int().min(1).optional().describe("First line to return (1-based)."),
      endLine: z.number().int().min(1).optional().describe("Last line to return (inclusive)."),
      lineNumbers: z.boolean().optional().describe("Prefix each line with `N | `."),
      startColumn: z.number().int().min(1).optional().describe("First column (character) of each line to return (1-based)."),
      endColumn: z.number().int().min(1).optional().describe("Last column of each line to return (inclusive)."),
      maxLineLength: z.number().int().min(100).max(190_000).optional().describe(`Cut lines longer than this (default ${READ_MAX_LINE}); cuts are always reported.`),
    },
    annotations: { readOnlyHint: true },
  }, async ({ project: ref, path, ...opts }) => {
    const p = await resolveProject(deps.ctx, ref);
    const text = await loadText(p.id, path);
    try {
      return formatRead(normalizePath(path), text, opts);
    } catch (e) {
      if (e instanceof RangeError) throw new ToolError(e.message);
      throw e;
    }
  });

  defineTool(server, "write_file", {
    title: "Write text file",
    description:
      `Create a text file or replace it completely. Collaborators see the change live, and the minimal difference is applied so their cursors survive. ` +
      `For changes to an existing file prefer edit_file (comment anchors in rewritten text are lost; the result lists them). Missing parent directories are created implicitly. Allowed extensions: ${textExtensions}. ${PATH_RULES}`,
    inputSchema: { project, path: z.string().describe("File path, e.g. `chapters/intro.typ`."), content: z.string().describe("Complete new content of the file (UTF-8).") },
    annotations: { destructiveHint: true, idempotentHint: true },
  }, async ({ project: ref, path, content }) => {
    const p = await resolveProject(deps.ctx, ref);
    const target = requireTextPath(path);
    if (Buffer.byteLength(content) > MAX_TEXT_BYTES) throw new ToolError(`Content is larger than the ${formatBytes(MAX_TEXT_BYTES)} limit for text files.`);
    const existed = (await store.readText(p.id, target).catch(() => null)) !== null;
    return withAnchorReport(deps, p.id, async () => {
      await store.writeText(p.id, target, content, deps.actor);
      announce(deps, p.id, target);
      return { text: `${existed ? "Replaced" : "Created"} ${target} (${splitLines(content).length} lines, ${formatBytes(Buffer.byteLength(content))}). Run compile to check it.` };
    });
  });

  defineTool(server, "edit_file", {
    title: "Edit text file",
    description:
      "Apply exact search-and-replace edits to a text file, atomically (all or none), in order: each edit sees the result of the previous one. " +
      "`oldText` must match the file character for character, including indentation, and must occur exactly once unless `replaceAll` is true: include a few surrounding lines to make it unique. " +
      "On a mismatch nothing is changed and the error shows the closest lines. Because edits are merged into the live document, concurrent changes by collaborators are preserved. " +
      "Read the relevant lines first (read_file) so that oldText is exact. The result lists comment threads whose anchored text was changed or deleted. For whole-line changes replace_lines / insert_text / move_lines avoid quoting large blocks.",
    inputSchema: {
      project,
      path: z.string().describe("File path, e.g. `main.typ`."),
      edits: z
        .array(
          z.object({
            oldText: z.string().min(1).describe("Exact text to find."),
            newText: z.string().describe("Replacement (may be empty to delete)."),
            replaceAll: z.boolean().optional().describe("Replace every occurrence instead of requiring exactly one."),
          }),
        )
        .min(1)
        .max(50)
        .describe("Edits applied in order, all or none (1-50)."),
    },
    annotations: { destructiveHint: true },
  }, async ({ project: ref, path, edits }) => {
    const p = await resolveProject(deps.ctx, ref);
    const target = normalizePath(path);
    const before = await loadText(p.id, target);
    simulateEdits(before, edits, target); // precise errors before touching the live document
    return withAnchorReport(deps, p.id, async () => {
      const updated = await store.editText(p.id, target, edits as TextEdit[], deps.actor);
      announce(deps, p.id, target);
      return { text: summarizeEdit(target, edits.length, before, updated, edits) };
    });
  });

  defineTool(server, "create_directory", {
    title: "Create directory",
    description: `Create an (empty) directory. Directories also appear implicitly when a file is written below them, so this is only needed for empty folders such as \`fonts/\` or \`img/\`. ${PATH_RULES}`,
    inputSchema: { project, path: z.string().describe("Directory path, e.g. `img`.") },
    annotations: { idempotentHint: true },
  }, async ({ project: ref, path }) => {
    const p = await resolveProject(deps.ctx, ref);
    const dir = normalizePath(path);
    await store.createDir(p.id, dir);
    announce(deps, p.id);
    return `Created directory ${dir}/`;
  });

  defineTool(server, "move_path", {
    title: "Move or rename",
    description:
      "Move or rename a file, asset or directory (with all its children). Fails if the destination exists. Comment threads move with their files. Typst `#import`/`#include`/`#image` paths that point to the old location are NOT rewritten: fix them afterwards (use search to find them). To move only some lines into another file, use move_lines.",
    inputSchema: { project, from: z.string().describe("Existing path."), to: z.string().describe("New path.") },
  }, async ({ project: ref, from, to }) => {
    const p = await resolveProject(deps.ctx, ref);
    return withAnchorReport(deps, p.id, async () => {
      await store.move(p.id, normalizePath(from), normalizePath(to), deps.actor);
      announce(deps, p.id, normalizePath(to));
      return { text: `Moved ${normalizePath(from)} to ${normalizePath(to)}. Update references to the old path if there are any. Comment threads on moved files move with them.` };
    });
  });

  defineTool(server, "delete_path", {
    title: "Delete file or directory",
    description: "Delete a file, asset or directory (recursively). Collaborators who have the file open lose it immediately. Comment threads on deleted files lose their anchor (the result lists them). Consider create_version first.",
    inputSchema: { project, path: z.string().describe("Path to delete.") },
    annotations: { destructiveHint: true },
  }, async ({ project: ref, path }) => {
    const p = await resolveProject(deps.ctx, ref);
    const target = normalizePath(path);
    return withAnchorReport(deps, p.id, async () => {
      await store.remove(p.id, target, deps.actor);
      announce(deps, p.id);
      return { text: `Deleted ${target}.` };
    });
  });

  defineTool(server, "search", {
    title: "Search text files",
    description:
      "Find text in all text files of a project (names of assets are not searched). Plain substring by default, case-insensitive; set `regex` for a JavaScript regular expression (at most 200 characters, stopped after 1.5 s; counts as a heavy request). " +
      "Returns `path:line: text` rows. Useful to locate a function, label, or every reference to a file before renaming it.",
    inputSchema: {
      project,
      query: z.string().min(1).describe("Text or regular expression."),
      regex: z.boolean().optional().describe("Treat query as a regular expression."),
      caseSensitive: z.boolean().optional().describe("Match case exactly (default false)."),
      path: z.string().optional().describe("Restrict to a file or directory prefix."),
      maxResults: z.number().int().min(1).max(500).optional().describe("Default 100."),
    },
    annotations: { readOnlyHint: true },
  }, async ({ project: ref, query, regex, caseSensitive, path, maxResults }) => {
    const p = await resolveProject(deps.ctx, ref);
    const flags = caseSensitive ? "" : "i";
    const scope = path ? normalizePath(path) : null;
    const limit = maxResults ?? 100;
    const { files } = await store.readAll(p.id);
    const searched = Object.entries(files).filter(([file]) => !scope || file === scope || file.startsWith(`${scope}/`)).sort(([a], [b]) => a.localeCompare(b));
    let hits: string[] = [];
    let total = 0;
    if (regex) {
      // a user-supplied regular expression can backtrack for minutes: it runs in a worker with a deadline, and counts as a heavy request
      checkPattern(query, flags);
      deps.heavyHit?.();
      ({ hits, total } = await regexSearch(query, flags, searched, limit));
    } else {
      const needle = caseSensitive ? query : query.toLowerCase(); // plain substring: linear, no pattern involved
      for (const [file, text] of searched) {
        splitLines(text).forEach((line, i) => {
          if (!(caseSensitive ? line : line.toLowerCase()).includes(needle)) return;
          total++;
          if (hits.length < limit) hits.push(`${file}:${i + 1}: ${line.trim().slice(0, 200)}`);
        });
      }
    }
    if (total === 0) return `No matches for ${JSON.stringify(query)}.`;
    return `${hits.join("\n")}${total > hits.length ? `\n… ${total - hits.length} more matches; narrow the query or path` : ""}`;
  });
}

/** Apply the edits in memory with the same semantics as the store, producing precise errors. */
export function simulateEdits(text: string, edits: TextEdit[], path: string): string {
  let current = text;
  edits.forEach((edit, i) => {
    const label = edits.length > 1 ? `Edit ${i + 1} of ${edits.length}` : "Edit";
    const at = occurrences(current, edit.oldText);
    if (at.length === 0) {
      throw new ToolError(`${label}: oldText was not found in ${path}; nothing was changed.\n${explainMissingText(current, edit.oldText)}`);
    }
    if (at.length > 1 && !edit.replaceAll) {
      throw new ToolError(`${label}: oldText matches ${describeOccurrences(current, at)} in ${path}; nothing was changed. Include more surrounding text to make it unique, or set replaceAll.`);
    }
    current = edit.replaceAll ? current.split(edit.oldText).join(edit.newText) : current.replace(edit.oldText, () => edit.newText);
  });
  return current;
}

function summarizeEdit(path: string, count: number, before: string, after: string, edits: TextEdit[]): string {
  const delta = splitLines(after).length - splitLines(before).length;
  const lines = splitLines(after);
  const regions: string[] = [];
  let budget = MAX_EDIT_CONTEXT_LINES;
  for (const edit of edits) {
    if (!edit.newText.trim() || budget <= 0) continue;
    const at = after.indexOf(edit.newText);
    if (at === -1) continue;
    const from = lineOf(after, at);
    const to = Math.min(from + splitLines(edit.newText).length - 1 + 1, from + budget);
    regions.push(numbered(lines, Math.max(1, from - 1), to));
    budget -= to - from + 2;
  }
  return `Edited ${path}: ${count} edit${count === 1 ? "" : "s"} applied (${delta >= 0 ? "+" : ""}${delta} lines, now ${lines.length}).${regions.length ? `\nResult:\n${regions.join("\n...\n")}` : ""}`;
}
