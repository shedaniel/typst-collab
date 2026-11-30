import type { ApiTokenInfo, TokenScope } from "@typst-collab/shared";
import type { NewToken } from "./authApi";
import { absoluteTime, relativeTime } from "~/lib/time";

export const TOKEN_LABEL_MAX = 40;
export const TOKEN_EXPIRY: { id: string; label: string; days: number | null }[] = [
  { id: "30", label: "30 days", days: 30 }, { id: "90", label: "90 days", days: 90 }, { id: "365", label: "1 year", days: 365 }, { id: "7", label: "7 days", days: 7 }, { id: "never", label: "Never", days: null },
];
export const DEFAULT_TOKEN_EXPIRY = "30";

export const SCOPE_TEXT: Record<TokenScope, { label: string; what: string }> = {
  read: { label: "Read only", what: "Opens, searches and compiles; changes nothing." },
  write: { label: "Read and write", what: "Also edits files, comments and restores versions." },
};

export interface TokenForm { label: string; scope: TokenScope; projectId: string; expires: string }
export const emptyTokenForm = (label = ""): TokenForm => ({ label, scope: "write", projectId: "", expires: DEFAULT_TOKEN_EXPIRY });

/** Validate the form and shape the request. The label becomes the agent's name ("<label> (agent)"). */
export function buildNewToken(f: TokenForm): { ok: true; body: NewToken } | { ok: false; error: string } {
  const label = f.label.trim();
  if (!label) return { ok: false, error: "Give the token a name, for example the tool that will use it." };
  if (label.length > TOKEN_LABEL_MAX) return { ok: false, error: `Names have at most ${TOKEN_LABEL_MAX} characters.` };
  if (/[\u0000-\u001f\u007f]/.test(label)) return { ok: false, error: "The name can’t contain control characters." };
  const days = TOKEN_EXPIRY.find((e) => e.id === f.expires)?.days ?? null;
  return { ok: true, body: { label, scope: f.scope, projectId: f.projectId || null, expiresInDays: days } };
}

/** Why a token card reads the way it does: state, last use, expiry. */
export function tokenLine(t: Pick<ApiTokenInfo, "status" | "createdAt" | "expiresAt" | "lastUsedAt" | "revokedAt">, now = Date.now()): string {
  const used = t.lastUsedAt ? `used ${relativeTime(t.lastUsedAt, now)}` : "never used";
  if (t.status === "revoked") return `Revoked ${t.revokedAt ? relativeTime(t.revokedAt, now) : ""}`.trim();
  if (t.status === "expired") return `Expired ${t.expiresAt ? relativeTime(t.expiresAt, now) : ""}; ${used}`.trim();
  return `${used}${t.expiresAt ? `, expires ${relativeTime(t.expiresAt, now)}` : ", never expires"}`;
}
export const tokenWhen = (t: Pick<ApiTokenInfo, "createdAt">) => `Created ${absoluteTime(t.createdAt)}`;

/**
 * The clients the Connect dialog can set up: one entry each, so adding a client is adding a row. `snippet` gets the endpoint, the
 * Authorization value (`null` without accounts: no header at all) and the raw token (or the placeholder) for clients that keep it in
 * an environment variable.
 *
 * Formats checked against the vendors' documentation in November 2026:
 *  - Claude Code: `claude mcp add --transport http NAME URL --header ...` (code.claude.com/docs/en/mcp).
 *  - Codex: `[mcp_servers.NAME]` in `~/.codex/config.toml` with `url` and `bearer_token_env_var` (the page shows `codex mcp add NAME --url URL`
 *    but documents no flag for the token variable, so the TOML is given; learn.chatgpt.com/docs/extend/mcp).
 *  - Antigravity: `mcpServers.NAME.serverUrl` + `headers` in `~/.gemini/config/mcp_config.json` (global) or `<workspace>/.agents/mcp_config.json`.
 *    One docs page says `url` also works, another that legacy `url`/`httpUrl` are unsupported, so `serverUrl` is used (antigravity.google/docs/mcp).
 *  - Gemini CLI: `gemini mcp add --transport http --header "Authorization: Bearer ..." NAME URL` (geminicli.com/docs/tools/mcp-server). Its docs say
 *    Antigravity CLI replaced Gemini CLI for some plans from June 2026.
 *  - VS Code: `.vscode/mcp.json` with `servers`, `type: "http"`, `url`, `headers` and a password `inputs` entry. The docs call this the older
 *    editor-managed format (the newer one is an `mcpServers` file, `.mcp.json`, with `${ENV}` references). Not tried against a running VS Code.
 *  - Cursor and Claude Desktop (through `mcp-remote`): as in earlier versions of this file.
 */
interface ClientDef { id: string; name: string; label: string; snippet(url: string, bearer: string | null, token: string): { lang: string; code: string; note: string } }
const json = (v: unknown) => JSON.stringify(v, null, 2);
export const CLIENTS = [
  { id: "claude-code", name: "Claude Code", label: "claude-code",
    snippet: (url, bearer) => ({ lang: "shell", code: `claude mcp add --transport http typst-collab ${url}${bearer ? ` --header "Authorization: ${bearer}"` : ""}`, note: "Run once in a terminal. Add --scope user to have it in every project." }) },
  { id: "claude-desktop", name: "Claude Desktop", label: "claude-desktop",
    snippet: (url, bearer) => ({
      lang: "json",
      code: json({ mcpServers: { "typst-collab": { command: "npx", args: ["-y", "mcp-remote", url, ...(url.startsWith("http://") ? ["--allow-http"] : []), ...(bearer ? ["--header", "Authorization:${AUTH_HEADER}"] : [])], ...(bearer ? { env: { AUTH_HEADER: bearer } } : {}) } } }),
      note: "Add to claude_desktop_config.json and restart. mcp-remote bridges Desktop to a remote server; the token sits in env so the space in the header is safe.",
    }) },
  { id: "cursor", name: "Cursor", label: "cursor",
    snippet: (url, bearer) => ({ lang: "json", code: json({ mcpServers: { "typst-collab": { url, ...(bearer ? { headers: { Authorization: bearer } } : {}) } } }), note: "Add to ~/.cursor/mcp.json, or .cursor/mcp.json in a project." }) },
  { id: "codex", name: "Codex", label: "codex",
    snippet: (url, bearer, token) => ({
      lang: "toml",
      code: `${bearer ? `# in the shell that starts Codex\nexport TYPST_COLLAB_TOKEN=${token}\n\n` : ""}# ~/.codex/config.toml\n[mcp_servers.typst-collab]\nurl = "${url}"${bearer ? '\nbearer_token_env_var = "TYPST_COLLAB_TOKEN"' : ""}`,
      note: "Codex reads the token from the environment, so it never sits in the file. Check with codex mcp list.",
    }) },
  { id: "antigravity", name: "Antigravity", label: "antigravity",
    snippet: (url, bearer) => ({ lang: "json", code: json({ mcpServers: { "typst-collab": { serverUrl: url, ...(bearer ? { headers: { Authorization: bearer } } : {}) } } }), note: "Add to ~/.gemini/config/mcp_config.json (or .agents/mcp_config.json in a workspace), or use Manage MCP Servers, then View raw config." }) },
  { id: "gemini-cli", name: "Gemini CLI", label: "gemini-cli",
    snippet: (url, bearer) => ({ lang: "shell", code: `gemini mcp add --transport http${bearer ? ` --header "Authorization: ${bearer}"` : ""} typst-collab ${url}`, note: "Run once in a terminal. Add --scope user to have it everywhere (the default is this project)." }) },
  { id: "vscode", name: "VS Code", label: "vscode",
    snippet: (url, bearer) => ({
      lang: "json",
      code: json({ ...(bearer ? { inputs: [{ type: "promptString", id: "typst-collab-token", description: "Typst Collab token", password: true }] } : {}), servers: { "typst-collab": { type: "http", url, ...(bearer ? { headers: { Authorization: "Bearer ${input:typst-collab-token}" } } : {}) } } }),
      note: bearer ? "Save as .vscode/mcp.json. VS Code asks for the token once and keeps it out of the file." : "Save as .vscode/mcp.json.",
    }) },
  { id: "generic", name: "Any MCP client", label: "my-agent",
    snippet: (url, bearer) => ({ lang: "text", code: `Endpoint:   ${url}\nTransport:  Streamable HTTP (stateless)\nAuth:       ${bearer ? `HTTP header  Authorization: ${bearer}` : "none"}`, note: "For any client that speaks MCP over Streamable HTTP." }) },
] as const satisfies readonly ClientDef[];

export type Client = (typeof CLIENTS)[number]["id"];
export const CLIENT_NAMES = Object.fromEntries(CLIENTS.map((c) => [c.id, c.name])) as Record<Client, string>;
export const CLIENT_LABEL = Object.fromEntries(CLIENTS.map((c) => [c.id, c.label])) as Record<Client, string>;
export const TOKEN_PLACEHOLDER = "<your-token>";

/** Ready-to-copy setup for a client. With `token` null (accounts mode before one is created) the placeholder stands in; without accounts there is no header at all. */
export function snippet(client: Client, url: string, token: string | null | undefined, accounts: boolean): { lang: string; code: string; note: string } {
  const t = token ?? TOKEN_PLACEHOLDER;
  const def: ClientDef = CLIENTS.find((c) => c.id === client) ?? CLIENTS[CLIENTS.length - 1]!;
  return def.snippet(url, accounts ? `Bearer ${t}` : null, t);
}
