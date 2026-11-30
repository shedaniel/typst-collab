# Connecting AI agents (MCP)

typst-collab speaks MCP over **Streamable HTTP** (stateless) at `<your URL>/mcp`. Agents can list, read and write projects, search, compile with diagnostics, **render pages as PNG so they can see the result**, export PDFs, manage versions and work with comment threads. Every edit goes through the live document, so people in the editor see an agent's changes as they happen, with the agent shown in presence and in the authorship colours.

Back to the [README](../README.md) · see also [Configuration](CONFIGURATION.md), [Operations](OPERATIONS.md), [Auth contract](AUTH.md) (section 9 and the P4 appendix).

## Quick path (accounts mode)

1. Sign in, open **Account** (avatar menu) and find the **Agent tokens** card, or open a project and use **Connect AI agent** in the header: it creates a token for you and shows a ready-to-copy setup for your client.
2. Choose a **name** (it becomes the agent's name: `claude-code` shows up as `claude-code (agent)`), a **scope** and optionally **one project**, and an expiry.
3. Copy the `tcp_...` secret **now**: it is shown once and only a hash is stored. A lost token cannot be recovered; create another.
4. Add it to your client:

```bash
# Claude Code (add --scope user to have it in every project)
claude mcp add --transport http typst-collab https://typst.example.com/mcp --header "Authorization: Bearer tcp_XXXXXXXX"
```

Cursor (`~/.cursor/mcp.json`, or `.cursor/mcp.json` in a project):

```json
{
  "mcpServers": {
    "typst-collab": {
      "url": "https://typst.example.com/mcp",
      "headers": { "Authorization": "Bearer tcp_XXXXXXXX" }
    }
  }
}
```

Claude Desktop (`claude_desktop_config.json`, then restart it). Desktop talks to remote HTTP servers through the `mcp-remote` bridge; the token goes into `env` so the space in the header value cannot be mangled:

```json
{
  "mcpServers": {
    "typst-collab": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://typst.example.com/mcp", "--header", "Authorization:${AUTH_HEADER}"],
      "env": { "AUTH_HEADER": "Bearer tcp_XXXXXXXX" }
    }
  }
}
```

Codex (`~/.codex/config.toml`; the token is read from the environment, so it never sits in the file):

```toml
# in the shell that starts Codex: export TYPST_COLLAB_TOKEN=tcp_XXXXXXXX
[mcp_servers.typst-collab]
url = "https://typst.example.com/mcp"
bearer_token_env_var = "TYPST_COLLAB_TOKEN"
```

Antigravity (`~/.gemini/config/mcp_config.json`, or `.agents/mcp_config.json` in a workspace; in the IDE: Manage MCP Servers, then View raw config):

```json
{
  "mcpServers": {
    "typst-collab": {
      "serverUrl": "https://typst.example.com/mcp",
      "headers": { "Authorization": "Bearer tcp_XXXXXXXX" }
    }
  }
}
```

Gemini CLI (add `--scope user` to have it everywhere):

```bash
gemini mcp add --transport http --header "Authorization: Bearer tcp_XXXXXXXX" typst-collab https://typst.example.com/mcp
```

VS Code (`.vscode/mcp.json`; it asks for the token once and keeps it out of the file):

```json
{
  "inputs": [{ "type": "promptString", "id": "typst-collab-token", "description": "Typst Collab token", "password": true }],
  "servers": {
    "typst-collab": {
      "type": "http",
      "url": "https://typst.example.com/mcp",
      "headers": { "Authorization": "Bearer ${input:typst-collab-token}" }
    }
  }
}
```

*Checked against the vendors' documentation in November 2026* (the list lives in `apps/web/src/features/auth/tokens.ts`): Codex documents `bearer_token_env_var` in the config file, not as a `codex mcp add` flag; Antigravity's docs disagree on whether `url` also works, so `serverUrl` is used; Gemini CLI's docs say Antigravity CLI replaced it for some plans from June 2026; VS Code's docs call `.vscode/mcp.json` the older editor-managed format (not tried here).

For a plain `http://` URL add `"--allow-http"` to `args`. Any other client: endpoint `<URL>/mcp`, transport *Streamable HTTP*, header `Authorization: Bearer tcp_...`.

Replace `https://typst.example.com` with your `PUBLIC_URL` (or `http://HOST:3000` for a local install). The in-app dialog fills the right URL and a fresh token.

## Token scopes and restrictions

| Setting | Effect |
|---|---|
| **Scope `read`** | Reading, searching, compiling, rendering, exporting a link, listing versions/comments/activity. The client only sees the read tools (about 16 of the 37): write tools are not offered and are refused if called anyway |
| **Scope `write`** | Everything your account may do on its projects: edit files, upload assets, versions, comments, undo own changes |
| **One project** | The token sees only that project; other projects do not exist for it (`list_projects` shows just one). Creating or deleting projects needs a `write` token **without** a project restriction |
| **Expiry** | 1 to 3650 days, or none. The web dialog defaults to 30 days |

Rules that always hold:

- **An agent never has more than its owner.** Its rights are the owner's rights on each project *right now*: remove someone from a project, or disable the account, and their agents lose access immediately (re-enabling the account revives non-revoked tokens). On a project where the account is a **manager** (shown as "Admin" in the People list) a write token may also rename the project and change its main file; deleting a project needs the owner role. A token of an *administrator* acts with that administrator's own projects and memberships, not as "admin of everything".
- **Tokens only work on `/mcp`.** The `Authorization` header is ignored on every other route, so a leaked agent token cannot reach accounts, sharing, settings or the REST API.
- **Attribution.** Edits and comments are recorded as `<name> (agent)` with the owner shown next to it; two accounts' agents with the same name are different authors. Before an agent's first change in a while a `Before <agent>` version is saved, so people can review and undo what it did (the review panel) and the agent itself has `list_my_changes` / `undo_my_changes`.
- **Quotas and limits** are the owner's: an agent's uploads count against the owner's storage, its compiles against the owner's concurrent-compile cap.
- **Rate limit:** `RATE_LIMIT_MCP_PER_MIN` (300) requests per minute per token, `429` + `Retry-After` beyond it. At most `MAX_TOKENS_PER_USER` (20) active tokens per account.
- **PDF export** returns a signed link that works without a session for 10 minutes and only for that project and those options (`embed: true` additionally returns small PDFs inline). Creating a link is audited.
- **Password reset.** After an administrator resets an account's password (or the CLI does), the account's tokens answer `403 password_change_required` until the person has chosen a new password.

Manage tokens under **Account > Agent tokens** (list, last use, revoke, remove revoked ones). Administrators can list and revoke everybody's tokens through the API (`GET /api/admin/tokens`, `DELETE /api/admin/tokens/:id`; there is no admin screen for it yet). Revocation is immediate: the next call is `401`.

## Errors an agent sees

| Response | Meaning |
|---|---|
| `401 unauthenticated` | No `Authorization` header (`WWW-Authenticate: Bearer realm="typst-collab"`) |
| `401 invalid_token` | Unknown, revoked, expired token, or the owner is disabled |
| `403 password_change_required` | The owner must choose a new password first |
| `403 setup_required` | The instance is still on the default admin password |
| tool error `forbidden` | A write tool with a read-only token, or a role that is too low for that project |
| `429` | Rate limit or the concurrent-compile cap |
| tool error `quota_exceeded`, `file_limit`, `upload_too_large` | The owner's storage or a size limit is reached (see [limits](../README.md#quotas-and-limits)) |
| `503 busy` | The compile queue is full: retry after the `Retry-After` seconds |

## `AUTH_MODE=none`

The endpoint is **open**: no token, no header. The agent's name comes from the `X-Collab-Name` header or the MCP `clientInfo` name (shown as `<name> (agent)`). Use the same commands without `--header`:

```bash
claude mcp add --transport http typst-collab http://HOST:3000/mcp
```

Anyone who can reach the server can use the endpoint, so only expose it on a trusted network. Tokens, scopes and quotas do not exist in this mode.

## Tools

Projects: `list_projects`, `create_project`, `get_project`, `rename_project`, `delete_project`. Files: `list_files`, `read_file`, `write_file`, `edit_file`, `create_directory`, `move_path`, `delete_path`, `search`, `set_main_file`. Assets: `list_assets`, `upload_asset` (base64, or a URL: private addresses are blocked unless `ALLOW_PRIVATE_FETCH`), `read_asset`. Compile: `compile`, `render_page`, `export_pdf`. Versions: `list_versions`, `create_version`, `restore_version`. Line editing: `replace_lines`, `insert_text`, `move_lines`. Document: `locate`, `document_outline`. Own work: `list_my_changes`, `undo_my_changes`. Review: `list_comments`, `add_comment`, `reply_to_comment`, `resolve_comment`, `accept_suggestion`, `reanchor_comment`, `get_activity`. Notes work the same way: any text file (`.md`, `.txt`, `.bib`, `.json`, ...) is read and written with `read_file`, `write_file` and `edit_file`, and a `.md` note open in the browser re-renders as the agent edits it; `compile` builds the project's entry `.typ` file; a note beside it is only a file that Typst may `read`. Details of each tool: [ARCHITECTURE.md](ARCHITECTURE.md#mcp-mcp-streamable-http-stateless-token-in-accounts-mode).

## Troubleshooting

- **`401 invalid_token` right after creating the token**: the token was copied with a trailing space or line break, or it was created on another instance (each instance has its own).
- **Works locally, `403 bad_origin` through a proxy**: tokens skip the cookie checks, but a request that also carries a foreign `Origin` is refused; MCP clients normally send none. See [Troubleshooting](OPERATIONS.md#troubleshooting).
- **The agent cannot see a project**: the token is restricted to another project, the project was shared with a different account, or the token is read-only and the tool needs write. `list_projects` shows exactly what the token can reach.
- **Behind a proxy the snippets show the wrong URL**: set `PUBLIC_URL`.
