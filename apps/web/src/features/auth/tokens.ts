import type { ApiTokenInfo, TokenScope } from "@typst-collab/shared";
import type { NewToken } from "./authApi";
import { absoluteTime, relativeTime } from "~/lib/time";

export const TOKEN_LABEL_MAX = 40;
export const TOKEN_EXPIRY: { id: string; label: string; days: number | null }[] = [
  { id: "30", label: "30 days", days: 30 }, { id: "90", label: "90 days", days: 90 }, { id: "365", label: "1 year", days: 365 }, { id: "7", label: "7 days", days: 7 }, { id: "never", label: "Never", days: null },
];
export const DEFAULT_TOKEN_EXPIRY = "30";

export const SCOPE_TEXT: Record<TokenScope, { label: string; what: string }> = {
  read: { label: "Read only", what: "The agent can open, search and compile your projects and read comments. It cannot change anything." },
  write: { label: "Read and write", what: "The agent can also edit files, add comments, create projects and restore versions, as you." },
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

/** The default agent name for a client. */
export const CLIENT_LABEL: Record<Client, string> = { "claude-code": "claude-code", "claude-desktop": "claude-desktop", cursor: "cursor", generic: "my-agent" };

export type Client = "claude-code" | "claude-desktop" | "cursor" | "generic";
export const CLIENT_NAMES: Record<Client, string> = { "claude-code": "Claude Code", "claude-desktop": "Claude Desktop", cursor: "Cursor", generic: "Any MCP client" };
export const TOKEN_PLACEHOLDER = "<your-token>";

/**
 * Ready-to-copy setup for each client. With `token` null (accounts mode before one is created) the placeholder stands in for it;
 * without accounts there is no header at all.
 */
export function snippet(client: Client, url: string, token: string | null | undefined, accounts: boolean): { lang: string; code: string; note: string } {
  const bearer = accounts ? `Bearer ${token ?? TOKEN_PLACEHOLDER}` : null;
  switch (client) {
    case "claude-code":
      return { lang: "shell", code: `claude mcp add --transport http typst-collab ${url}${bearer ? ` --header "Authorization: ${bearer}"` : ""}`, note: "Run this once in a terminal. Add --scope user to make it available in every project." };
    case "claude-desktop":
      return {
        lang: "json",
        code: JSON.stringify({ mcpServers: { "typst-collab": { command: "npx", args: ["-y", "mcp-remote", url, ...(url.startsWith("http://") ? ["--allow-http"] : []), ...(bearer ? ["--header", "Authorization:${AUTH_HEADER}"] : [])], ...(bearer ? { env: { AUTH_HEADER: bearer } } : {}) } } }, null, 2),
        note: "Add to claude_desktop_config.json, then restart Claude Desktop. (mcp-remote bridges Desktop to a remote HTTP server; the token goes in env so the space in the header is safe.)",
      };
    case "cursor":
      return { lang: "json", code: JSON.stringify({ mcpServers: { "typst-collab": { url, ...(bearer ? { headers: { Authorization: bearer } } : {}) } } }, null, 2), note: "Add to ~/.cursor/mcp.json, or to .cursor/mcp.json inside a project." };
    default:
      return { lang: "text", code: `Endpoint:   ${url}\nTransport:  Streamable HTTP (stateless)\nAuth:       ${bearer ? `HTTP header  Authorization: ${bearer}` : "none"}`, note: "Point any client that speaks MCP over Streamable HTTP at this endpoint." };
  }
}
