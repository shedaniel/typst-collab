import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { InvalidPathError, type ClientIdentity, type ProjectSummary, type TreeEntry } from "@typst-collab/shared";
import type { z } from "zod";
import type { AppContext } from "../context";
import { AppError } from "../core/errors";
import { log } from "../core/log";
import { toolAccess } from "./access";

/** An expected failure that is reported to the agent as a tool error (isError) with this message. */
export class ToolError extends Error {}

export interface McpDeps {
  /** `read`: a read-only API token (write tools are not offered and are refused if called). Default `write`. */
  scope?: "read" | "write";
  /** Name of the single project a restricted token may use (for the instructions text). */
  restrictedProject?: string;
  ctx: AppContext;
  /** The agent on whose behalf writes are made. */
  actor: ClientIdentity;
  /** Externally reachable base URL of this server (no trailing slash). */
  publicBase: string;
  /**
   * accounts mode: a signed, expiring download link query for one export (`?exp=..&sig=..`), audited. An API token does not work on the REST API,
   * so without it an agent could only be handed a URL that needs a browser session. Absent in `none` mode (plain links work there).
   */
  /** accounts mode: count one request against the heavy bucket (`RATE_LIMIT_HEAVY_PER_MIN`); throws a 429 when it is used up. */
  heavyHit?: () => void;
  signExportLink?: (projectId: string, purpose: "pdf" | "png", file: string, params: URLSearchParams) => { query: string; expiresAt: number };
}

export type ToolOutput = string | CallToolResult;

const text = (t: string): CallToolResult => ({ content: [{ type: "text", text: t }] });

/** The deps of the request a server was built for (so `defineTool` can enforce the token scope centrally). */
export const serverDeps = new WeakMap<McpServer, McpDeps>();

/**
 * Register a tool whose errors become `isError` results with a message the model can act on. Read/write classification and the
 * read-only-token rule live HERE (from `TOOL_ACCESS`), not in the individual tools: an unclassified tool fails at registration, write
 * tools are not offered to read-only tokens (and refused if called anyway), and `readOnlyHint` always matches the classification.
 */
export function defineTool<Shape extends z.ZodRawShape>(
  server: McpServer,
  name: string,
  config: { title: string; description: string; inputSchema: Shape; annotations?: ToolAnnotations },
  run: (args: z.infer<z.ZodObject<Shape>>) => Promise<ToolOutput>,
): void {
  const access = toolAccess(name);
  if (!access) throw new Error(`MCP tool "${name}" has no read/write classification: add it to TOOL_ACCESS (mcp/access.ts)`);
  const readOnlyToken = serverDeps.get(server)?.scope === "read";
  if (access === "write" && readOnlyToken) return;
  config = { ...config, annotations: { ...config.annotations, readOnlyHint: access === "read" } };
  const handler = async (args: z.infer<z.ZodObject<Shape>>): Promise<CallToolResult> => {
    try {
      if (access === "write" && serverDeps.get(server)?.scope === "read") throw new ToolError(`"${name}" changes the project, but this API token is read-only.`);
      const out = await run(args);
      return typeof out === "string" ? text(out) : out;
    } catch (e) {
      return { isError: true, content: [{ type: "text", text: describeError(e) }] };
    }
  };
  // The SDK's generic callback typing cannot see through `z.ZodRawShape`; the handler above has the exact shape.
  server.registerTool(name, config, handler as never);
}

function describeError(e: unknown): string {
  if (e instanceof ToolError || e instanceof AppError || e instanceof InvalidPathError) return e.message;
  log.error("mcp tool failed", { error: e });
  return `Unexpected error: ${e instanceof Error ? e.message : String(e)}`;
}

/** Resolve `project` given as id or (case-insensitive) exact name. */
export async function resolveProject(ctx: AppContext, ref: string): Promise<ProjectSummary> {
  const wanted = ref.trim();
  const all = await ctx.store.listProjects();
  const byId = all.find((p) => p.id === wanted);
  if (byId) return byId;
  const byName = all.filter((p) => p.name.toLowerCase() === wanted.toLowerCase());
  if (byName.length === 1) return byName[0]!;
  if (byName.length > 1) {
    throw new ToolError(`Project name "${ref}" is ambiguous; use the id instead: ${byName.map((p) => `${p.id} (${p.name})`).join(", ")}`);
  }
  const names = all.slice(0, 15).map((p) => `${p.id} "${p.name}"`).join(", ");
  throw new ToolError(`No project with id or name "${ref}".${all.length ? ` Available: ${names}${all.length > 15 ? ", …" : ""}` : " There are no projects yet; use create_project."}`);
}

export const PATH_RULES =
  "Paths are project-relative with forward slashes, no leading slash and no `..` (e.g. `chapters/intro.typ`). " +
  "In Typst source, `#include \"chapters/intro.typ\"` is relative to the including file, `\"/img/logo.png\"` is relative to the project root.";

export const PROJECT_ARG = "Project id (10 chars, e.g. `k3j9x0a2bc`) or its exact name (case-insensitive).";

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

const MAX_TREE_LINES = 400;

/** Compact listing: one line per entry, directories with a trailing slash. */
export function formatTree(entries: TreeEntry[], opts: { mainFile?: string } = {}): string {
  if (entries.length === 0) return "(empty)";
  const lines = entries.slice(0, MAX_TREE_LINES).map((e) => {
    if (e.type === "dir") return `${e.path}/`;
    const flags = [e.type === "asset" ? `asset${e.mime ? ` ${e.mime}` : ""}` : null, e.size !== undefined ? formatBytes(e.size) : null, e.path === opts.mainFile ? "main" : null];
    return `${e.path}  (${flags.filter(Boolean).join(", ")})`;
  });
  if (entries.length > MAX_TREE_LINES) lines.push(`… ${entries.length - MAX_TREE_LINES} more entries; narrow with list_files(path)`);
  return lines.join("\n");
}

export const isoTime = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");

/** Show the agent in the project's presence list while it edits. */
export function announce(deps: McpDeps, projectId: string, file?: string): void {
  deps.ctx.store.announcePresence(projectId, deps.actor, { file, ttlMs: 20_000 });
}
