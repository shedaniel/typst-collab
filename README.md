<img src="assets/icon.svg" width="64" height="64" alt="">

# typst-collab

**A self-hosted, real-time collaborative [Typst](https://typst.app) editor.** Open a project, share the link, and edit together: live cursors, a vector live preview that updates as you type, and full language-server intelligence. Real accounts with roles (owner, editor, commenter, viewer), share links for guests, invites, storage quotas and an admin area, so it can serve a team or a class and not only a trusted LAN. AI agents are first-class: every project is reachable through an MCP server with per-user, revocable API tokens.

> **Accounts are on by default** (`AUTH_MODE=accounts`). On the first start the administrator is `admin` / `admin` and the instance is locked down until that password is changed ([first start](#first-start)). For a trusted LAN, or to keep the behaviour of the pre-accounts version, set **`AUTH_MODE=none`**: no sign-in, anyone who can reach the server can read, edit and delete every project ([what it does](#auth_modenone-lan-and-legacy-installs)).

![Editing a report together: three collaborators, live preview following the cursor](docs/screenshots/workspace-light.png)

More in [Screenshots](#screenshots).

**Documentation:** [Configuration reference](docs/CONFIGURATION.md) · [Operations guide](docs/OPERATIONS.md) (admin, reverse proxy, backup, upgrading, troubleshooting) · [MCP / AI agents](docs/MCP.md) · [Auth and accounts contract](docs/AUTH.md) · [Architecture](docs/ARCHITECTURE.md)

## Contents

[Features](#features) · [Quick start](#quick-start) · [Screenshots](#screenshots) · [Accounts, roles and sharing](#accounts-roles-and-sharing) · [Configuration](#configuration) · [AI agents (MCP)](#connecting-ai-agents-mcp) · [Administration](#administration) · [Security](#security) · [Deployment](#deployment) · [Backup and upgrading](#backup-and-restore) · [Troubleshooting](#troubleshooting) · [Performance](#performance) · [Architecture](#architecture) · [Toolchain, MinIO and fonts](#toolchain-minio-image-and-fonts) · [Development](#development) · [License](#license)

## Features

- **Real-time collaboration** on a Yjs CRDT: multi-cursor editing, selections, "who is in which file" presence. Accounts supply the name, avatar and colour; collaborators' IP addresses are shown on hover (configurable with `SHOW_IPS`).
- **Accounts, roles and sharing**: sign-in with server-side sessions, project roles (owner / editor / commenter / viewer), instance administrators, **share links** (view, comment or edit, with expiry and use limits, with or without an account), invite links, per-user storage quotas, an audit log. Switch it all off with `AUTH_MODE=none`.
- **Editor**: CodeMirror 6 with Typst syntax highlighting and the **tinymist** language server (completion, diagnostics, hover, signature help, outline, go to definition, rename, formatting).
- **Live preview**: Typst compiled to WebAssembly in the browser (`@myriaddreamin/typst.ts`), incremental vector rendering, compile errors surfaced in place.
- **Notes**: keep Markdown (`.md`) and plain-text (`.txt`) notes next to your Typst sources. Notes are edited with their own toolbar, shortcuts and spell check, and a `.md` file replaces the Typst preview with its rendered, sanitised Markdown (GitHub flavour: tables, task lists, code, project images, links to other files) while it is open. Other text files (`.json`, `.yml`, `.css`, ...) get the highlighting of their own language.
- **Projects**: project list ("My projects", "Shared with me"), templates (article, report, CV, letter, slides, ...), ZIP import/export, PDF export, images / fonts / PDFs as assets stored in S3 (MinIO), comments and suggestions.
- **AI check**: editors can run the prose of a file or selection through an AI-text detector ([ZeroGPT](docs/CONFIGURATION.md#ai-check-ai-text-detector)) and see the verdict and flagged sentences. On by default (the text then leaves the server; keyless access is unofficial, `ZEROGPT_API_KEY` uses the official API, `AI_DETECT=off` disables it).
- **Version history**: automatic and named snapshots, diff view, one-click restore.
- **Packages and fonts**: `@preview` packages are proxied and cached by the server. A preloaded [font pack](#fonts) (New Computer Modern Sans/Mono/Math, Libertinus, Inter, Noto incl. CJK and emoji, STIX Two, Source/Fira/IBM Plex families, ...) plus custom fonts per project.
- **AI agents over MCP**: a Streamable-HTTP MCP endpoint (`/mcp`) to read and edit files, compile, and *see* rendered pages as images. Agents authenticate with personal tokens (read or write scope, optionally one project), are attributed in the document, and their edits appear live to human collaborators and can be reviewed and reverted.
- **Single `docker compose up`**: app, MinIO and bucket bootstrap included. Multi-arch images (amd64 and arm64).

## Quick start

Requirements: Docker with the Compose plugin (v2.20+).

```bash
git clone <this repo> typst-collab && cd typst-collab
cp .env.example .env        # optional but recommended: change the MinIO credentials, set ADMIN_PASSWORD
docker compose up -d --build
```

Open <http://localhost:3000>. The first build downloads the Typst toolchain and the font pack and compiles the web app, so it takes a few minutes (about 6 minutes on a fast connection; the image is about 870 MB). Later rebuilds reuse the cached layers.

| URL | What |
|---|---|
| `http://HOST:3000` | The editor (and `/api`, `/ws`, `/mcp`) |
| `http://HOST:9001` | MinIO admin console (login: `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD`) |

Stop / remove:

```bash
docker compose down        # keep data
docker compose down -v     # also delete the app-data and minio-data volumes (destroys all projects!)
```

The stack's compose project name is fixed to `typst-collab` (`name:` in `docker-compose.yml`), so its volumes are always `typst-collab_app-data` and `typst-collab_minio-data`. The local development stack (below) uses a separate project, `typst-collab-dev`.

### First start

In the default `accounts` mode the log shows (`docker compose logs app`):

```
created the administrator account "admin" with the default password "admin"; it must be changed at first sign-in (the instance is locked down until then)
```

1. Open the app: you get the sign-in page. Sign in as **`admin` / `admin`**.
2. You are taken to **"Choose a new password"** (10+ characters). Until you have done this the instance is in *setup state*: only sign-in, password change and sign-out work, and registration, share links, tokens and every project return `403 setup_required`. This does not stop someone who reaches a fresh instance before you: whoever signs in first with `admin`/`admin` chooses the password and owns the instance. **If the server is reachable beyond your own machine or LAN, set `ADMIN_PASSWORD` before the first start** (below).
3. Create accounts under **Admin > Users** (or send invites), and start working.

To skip the default password, set the first administrator in `.env` **before the first start**: `ADMIN_USERNAME=alice` and `ADMIN_PASSWORD=<10+ characters>` (no forced change then). These two variables are only read when no user exists yet; changing them later has no effect (use the account page or `docker compose exec app typst-collab-admin reset-password <user>`).

If the data already contains projects (an upgrade from the pre-accounts version, or a previous `AUTH_MODE=none` run), the first start also assigns **all of them to the administrator** (`assigned N ownerless project(s) to "admin"`). See [Upgrading](#upgrading).

### `AUTH_MODE=none`: LAN and legacy installs

`AUTH_MODE=none` in `.env` restores the behaviour of the version before accounts:

- **No sign-in at all.** Everyone who can reach the port can list, read, edit, export and delete every project, and use the MCP endpoint. Only run it on a trusted network or behind a VPN / authenticating proxy.
- Each browser session gets a random name, avatar and colour (editable, kept in the browser); there are no accounts, roles, share links, invites, tokens, quotas or rate limits, and no Share/Admin/Account screens. Presence shows IP addresses (`SHOW_IPS`).
- MCP is open; the agent's name comes from the `X-Collab-Name` header or the MCP client name.
- Still applied in this mode: the resource caps that protect the host (`MAX_ZIP_MB`, `LSP_MAX_SESSIONS`, `COMPILE_QUEUE_*`, `WS_MAX_BUFFERED_MB`), 100 MiB per uploaded asset and 2 MiB per text file. `TRUST_PROXY`, `ALLOWED_ORIGINS` and `COOKIE_SECURE` are ignored.
- Switching is safe in both directions: from `none` to `accounts` the first start gives existing projects to the administrator; from `accounts` back to `none` users, shares and tokens are hidden but not deleted.
- The server prints one line at start-up: `AUTH_MODE=none: no authentication; ...`, and `GET /api/auth/config` reports `"mode":"none"`.

## Screenshots

Light and dark follow the system setting (or the theme menu). The screenshots use a demo instance with five accounts; names, projects and documents are made up.

| | |
|---|---|
| ![Workspace, light](docs/screenshots/workspace-light.png) | ![Workspace, dark](docs/screenshots/workspace-dark.png) |
| **Workspace** (light): file tree, editor with collaborators' cursors and avatars, live preview | **Workspace** (dark) |

### Writing

| | |
|---|---|
| ![Completion](docs/screenshots/completion.png) **Language server**: tinymist completion, signature help and docs | ![Insert table](docs/screenshots/table-dialog.png) **Insert table**: pick a size or paste cells from a spreadsheet |
| ![Symbol palette](docs/screenshots/math-palette.png) **Math and symbol palette** with rendered previews | ![Export](docs/screenshots/export-dialog.png) **Export**: PDF/A, PDF/UA, page ranges, PNG and SVG |
| ![Presentation mode](docs/screenshots/presentation.png) **Presentation mode** (slides template) | ![Page diff](docs/screenshots/versions-diff.png) **Version history**: rendered page diff against a named version |

### Collaboration

| | |
|---|---|
| ![Comments](docs/screenshots/comments.png) **Comments**: threads anchored to text, replies, suggestions and pins | ![Authorship](docs/screenshots/authorship.png) **Authorship colours** with a legend for people and agents |
| ![Word count](docs/screenshots/word-count.png) **Word count** split by author (people and agents) | ![Share dialog](docs/screenshots/share-dialog.png) **Sharing**: owner, admin, editor, commenter and viewer roles |
| ![Share links](docs/screenshots/share-links.png) **Share links**: viewer, commenter or editor, with expiry and revoke | ![Guest view](docs/screenshots/guest-view.png) **Guest on a viewer link**: read-only editor, no account needed |

### Agents

| | |
|---|---|
| ![Connect an AI agent](docs/screenshots/connect-agent.png) **Connect an AI agent**: token and ready-to-paste setup per client | ![New token](docs/screenshots/token-dialog.png) **Agent tokens**: read or write, one project or all, with an expiry |
| ![Agent review](docs/screenshots/agent-review.png) **Agent review**: what an MCP agent changed, with revert | |

### Accounts and admin

| | |
|---|---|
| ![Sign in](docs/screenshots/login-light.png) **Sign in** | ![Projects, light](docs/screenshots/home-light.png) **Projects**: "My projects" and "Shared with me", with role chips |
| ![Projects, dark](docs/screenshots/home-dark.png) **Projects** (dark) | ![Account](docs/screenshots/account.png) **Account**: profile, storage, sessions, agent tokens |
| ![Storage](docs/screenshots/quota.png) **Storage**: the owner's quota meter and where the space goes | ![Admin: users](docs/screenshots/admin-users.png) **Admin, users**: roles and per-user storage |
| ![Admin: projects](docs/screenshots/admin-projects.png) **Admin, projects**: every project on the server | ![Admin: audit log](docs/screenshots/admin-audit.png) **Admin, audit log**: who did what, with filters |
| ![About](docs/screenshots/about.png) **About**: what the server does, including the sharing and accounts group | |

## Accounts, roles and sharing

Applies to `AUTH_MODE=accounts` (the default). The full contract is [`docs/AUTH.md`](docs/AUTH.md).

**Roles.** An account is either an instance **admin** or a regular **user**. On each project the strongest of owner (who created it, or who it was transferred to), membership and share link applies: **owner > manager > editor > commenter > viewer**. A **manager** (called **"Admin"** in the project's People list) can do everything an editor can plus manage sharing and the project's settings; only owners (and instance admins) delete or transfer the project and see its storage. Instance admins have owner rights on every project. Whatever the role, a project nobody gave you access to answers "not found".

| Action | viewer | commenter | editor | manager | owner | instance admin |
|---|:-:|:-:|:-:|:-:|:-:|:-:|
| Open, read files and assets, live preview, version list, activity | yes | yes | yes | yes | yes | yes |
| Export PDF / PNG / SVG / ZIP | yes | yes | yes | yes | yes | yes |
| Comment, reply, suggest edits; resolve own threads | | yes | yes | yes | yes | yes |
| Edit text, upload / move / delete assets, create and restore versions | | | yes | yes | yes | yes |
| Accept / reject suggestions, resolve any thread | | | yes | yes | yes | yes |
| Share (members including other managers, links, invites), rename, set the main file, delete / prune versions | | | | yes | yes | yes |
| Delete project, transfer ownership, storage view, delete others' comments | | | | | yes | yes |
| "Copy to my account" | if allowed | if allowed | if allowed | yes | yes | yes |
| Admin area, all projects, users, settings, audit | | | | | | yes |

A manager cannot change their own role, touch the owner, or give out `manager` through a share link (links and guests are viewer, commenter or editor only). Storage is always charged to the owner.

Viewers and commenters get a read-only editor and the server drops their document changes, so this is enforced server-side, not just in the UI. Guests (share links) get exactly the link's role and never more; they cannot see other projects, use MCP or open the account pages, and can export only while the admin setting "guests can export" is on.

### Sharing

- **Members:** the project's **Share** dialog (owners, project admins (managers) and instance admins) adds existing users by username with a role (admin, editor, commenter, viewer) and a "can copy" switch. Projects they can reach show up under **Shared with me**.
- **Share links** (`/s/<token>`): role viewer, commenter or editor; expiry (1 hour, 1 day, 7 days, 30 days or never); optional use limit and label; **"Require an account"** (visitors must sign in or register first) and **"Allow copying"**. Without "require an account", visitors become **guests**: they choose a display name and need no account. The address is shown once at creation; revoke a link and its guests are signed out within seconds. At most `MAX_LINKS_PER_PROJECT` (20) active links per project. The admin setting "editor links without an account" can turn anonymous edit links off.
- **Invites** (`/invite/<token>`): create accounts without e-mail. Admins create them (optionally straight into a project with a role); with `USERS_CAN_INVITE` and `REGISTRATION=invite|open`, regular users can too. Single use, expire after 7 days by default.
- **Registration mode** (`REGISTRATION`, changeable by admins at runtime): `closed` (default, only admins create accounts), `invite` (accounts only through invite links), `open` (anyone can register at `/register`). There is no e-mail: nobody can reset their own password, an admin issues a temporary password (or use the CLI, see [Administration](#administration)).
- **Copy to my account** clones a project (files and assets; not history, comments or members) as a new project owned by you; it counts against your storage. Allowed for owners and admins, and for members/links the owner allowed it for.
- **Transfer ownership:** owner or admin to any account; the previous owner can stay as admin (manager), editor, commenter or viewer. This is how you move projects from the pre-accounts days to a person's own account.

### Quotas and limits

Charged to the **owner** of a project (so a collaborator's uploads use the owner's space); administrators are exempt; nothing is enforced with `AUTH_MODE=none`. Defaults come from the environment, administrators change them under *Admin > Settings*, and set per-user overrides under *Admin > Users*.

| Limit | Default | Variable |
|---|---|---|
| Storage per account (unique asset blobs + text + versions of everything it owns) | 1 GiB | `DEFAULT_USER_STORAGE_MB` |
| Projects per account | unlimited | `DEFAULT_USER_MAX_PROJECTS` |
| One project's size | unlimited | `MAX_PROJECT_MB` |
| One uploaded file | 100 MiB | `MAX_UPLOAD_MB` |
| Files per project (text + assets) | 500 | `MAX_FILES_PER_PROJECT` |
| Text of one live document | 64 MiB | `MAX_DOC_MB` |
| Concurrent compiles / editor language servers per account; websockets per address | 2 / 4 / 40 | `MAX_COMPILES_PER_USER`, `MAX_LSP_PER_USER`, `MAX_WS_PER_IP` |
| API / compile-export / MCP requests per minute | 600 / 30 / 300 | `RATE_LIMIT_*_PER_MIN` |

At **80 %** of the storage limit a meter turns amber; at **100 %** the owner's projects refuse uploads, ZIP imports, copies, new projects and manual versions (with a message naming the owner); **text edits continue until 110 %**, after which edits that add text are removed again by the server (the web app offers "Copy what I typed" first). Deleting assets or old versions frees space (Storage dialog). `0` means unlimited for the limits above. ZIP imports are checked on their real, decompressed size. Every limit and its range: [`docs/CONFIGURATION.md`](docs/CONFIGURATION.md).

## Configuration

Everything is configured through environment variables; with Docker Compose put them in `.env` (see [`.env.example`](.env.example)). All have defaults, and an invalid value stops the server at start-up with a clear message. The ones you will most likely touch:

| Variable | Default | Description |
|---|---|---|
| `AUTH_MODE` | `accounts` | `accounts` or `none` (no authentication at all) |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | `admin` / _(empty)_ | First start only. Without a password: `admin`/`admin` and a forced change |
| `REGISTRATION` | `closed` | `closed` / `invite` / `open` (runtime-changeable) |
| `PUBLIC_URL` | _(empty)_ | Public base URL, e.g. `https://typst.example.com`. **Set it behind any proxy**: share/invite links, MCP snippets, allowed origin |
| `TRUST_PROXY` | `1` in the compose files, `0` with the published-port override | Proxies in front whose `X-Forwarded-*` headers are trusted |
| `COOKIE_SECURE` | `auto` | `true` for HTTPS deployments |
| `ALLOWED_ORIGINS` | _(empty)_ | Extra browser origins besides the page's own and `PUBLIC_URL` |
| `APP_PORT` / `APP_INTERNAL_PORT` | `3000` / `3000` | Host port (published by the override file) / port inside the container (proxies route to it) |
| `DEFAULT_USER_STORAGE_MB` | `1024` | Storage quota per account |
| `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD` | `typstcollab` / `change-me-minio-secret` | MinIO credentials: **change them** before the first start |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` |

**All variables** (auth, cookies, proxy trust, origins, registration, sharing, limits and quotas, rate limits, compile queue, language-server and websocket caps, ZIP, tokens, S3, toolchain build arguments), with defaults, ranges and which apply in `none` mode: [`docs/CONFIGURATION.md`](docs/CONFIGURATION.md). The compose files pass every one of them through.

Using an external S3 (AWS S3, Cloudflare R2, Garage, SeaweedFS, ...): set all `S3_*` variables in `.env`, create the bucket yourself, and start only the app: `docker compose up -d --build --no-deps app`.

## Connecting AI agents (MCP)

The server speaks MCP over Streamable HTTP at `<URL>/mcp`: tools to read and edit files, search, compile with diagnostics, **render pages to PNG so the agent can see the result**, export PDFs, manage versions and comments. The in-app **Connect AI agent** dialog creates a token and shows ready-to-copy snippets. Full guide: [`docs/MCP.md`](docs/MCP.md).

**Accounts mode: create a token** under *Account > Agent tokens* (or in the Connect dialog): a name (becomes `<name> (agent)` in the document), a scope (`read`: only reading, compiling, rendering; `write`: everything your account may do), optionally **one project**, an expiry. The `tcp_...` secret is shown **once**. An agent can never do more than its owner can right now, tokens only work on `/mcp`, edits are attributed to the agent with the owner shown, and the owner's quota applies.

```bash
# Claude Code
claude mcp add --transport http typst-collab https://typst.example.com/mcp --header "Authorization: Bearer tcp_XXXXXXXX"
```

```json
{
  "mcpServers": {
    "typst-collab": { "url": "https://typst.example.com/mcp", "headers": { "Authorization": "Bearer tcp_XXXXXXXX" } }
  }
}
```

The JSON above is for Cursor (`~/.cursor/mcp.json`). The Connect dialog and [`docs/MCP.md`](docs/MCP.md) also have Claude Desktop (through `mcp-remote`), **Codex** (`bearer_token_env_var` in `~/.codex/config.toml`), **Antigravity** (`serverUrl` in `mcp_config.json`), Gemini CLI and VS Code, plus details on scopes, project-restricted tokens and errors. **`AUTH_MODE=none`:** the endpoint is open, use the same commands without the header (the agent's name comes from `X-Collab-Name` or the client name).

## Administration

Admins get an **Admin** area: **Users** (create, roles, disable, reset password, sessions, storage overrides), **Invites**, **Projects** (all projects, size, members, links, transfer ownership, delete), **Settings** (registration, guest options, the instance limits) and **Audit** (sign-ins, changes, link and token events; 90 days). Details and the rotation checklist: [`docs/OPERATIONS.md`](docs/OPERATIONS.md#administration).

Command line, on the same database (also while the server runs):

```bash
docker compose exec app typst-collab-admin list-users
docker compose exec app typst-collab-admin create-user alice [--admin] [--password '...'] [--name "Alice"]
docker compose exec app typst-collab-admin reset-password alice     # prints a one-time temporary password
```

**Locked out?** There is no e-mail reset by design. `reset-password <admin>` prints a temporary password, signs that user out everywhere, clears their lockout and ends the setup state; the user must choose a new password at the next sign-in. On Coolify run the same commands in the service terminal.

## Security

- **Use HTTPS** for anything beyond a trusted LAN: terminate TLS in a reverse proxy (Caddy, Traefik, Coolify, nginx) or with `tailscale serve`, and set `PUBLIC_URL=https://...`, `COOKIE_SECURE=true` and `TRUST_PROXY` to the number of proxies in front. Without the right `TRUST_PROXY`, logins and edits can fail with `403 bad_origin`, or every user shares one address for lockouts and caps. The proxy must pass websocket upgrades (`/ws/*`) and `X-Forwarded-For`/`-Proto`/`-Host`.
- **Do not publish MinIO** (the compose files keep the S3 port internal) and change `MINIO_ROOT_PASSWORD`. The bundled MinIO image is frozen and gets no security updates ([MinIO image](#minio-image)).
- Passwords are stored as argon2id hashes (10+ characters, common passwords refused); sessions, share links, invites and API tokens are random secrets stored **only as SHA-256 hashes** and shown once; sign-in is rate limited with lockouts; cross-origin writes are refused (`Origin` check, strict CSP).
- **Not encrypted:** there is no end-to-end encryption (the server has to read documents to compile them, run the language server and serve MCP), the bundled storage is unencrypted at rest, and traffic inside the compose network is plain. Use disk or volume encryption (or S3 server-side encryption) if the host is not trusted.
- **Backups contain secrets:** password hashes, token/link hashes, the audit log with IP addresses and the key for signed PDF links. Protect and encrypt them; restoring an old one resurrects revoked links and old passwords. How to rotate everything: [`docs/OPERATIONS.md`](docs/OPERATIONS.md#security-notes).
- **Tailscale identity headers are not trusted** for authentication; being on the tailnet is not being signed in.
- With `AUTH_MODE=none` there is **no authentication or authorization**: do not publish the ports to the internet; bind to an internal interface if needed (e.g. `"10.0.0.5:3000:3000"` in `docker-compose.override.yml`), or put it behind a VPN or an authenticating proxy (OAuth2 Proxy, Authelia, Cloudflare Access).

## Deployment

### Docker Compose

`docker compose up -d --build` loads `docker-compose.yml` plus `docker-compose.override.yml`, which publishes the app on `${APP_PORT:-3000}` and the MinIO console on `${MINIO_CONSOLE_PORT:-9001}` and sets `TRUST_PROXY=0` (the port is reachable directly, so forwarding headers from clients are not trusted). **If you put a reverse proxy on the same host in front of that published port, set `TRUST_PROXY=1` in `.env`** (and `PUBLIC_URL`, `COOKIE_SECURE=true`). The base file alone publishes no ports and defaults `TRUST_PROXY` to `1`, which is what proxy platforms need.

### Coolify (or any reverse-proxy platform)

`docker-compose.yml` publishes **no host ports**, so it works as-is with Coolify, Traefik, Caddy or Portainer; the host-port mappings live in `docker-compose.override.yml`, which only plain `docker compose up` loads (Coolify runs `docker compose -f docker-compose.yml ...`, which skips it).

1. In Coolify create a **Docker Compose** resource from this repository (compose file: `docker-compose.yml`).
2. Set the domain of the **`app`** service, including the container port, e.g. `https://typst.example.com:3000`. The port after the domain is `APP_INTERNAL_PORT` (default `3000`; to change it set `APP_INTERNAL_PORT` in the resource's variables and use the same number in the domain).
3. Environment variables of the resource:
   - `AUTH_MODE` (leave `accounts`, or `none` only for a private network),
   - `PUBLIC_URL=https://typst.example.com`,
   - `TRUST_PROXY=1` (the default; use `2` if another proxy such as Cloudflare sits in front of Coolify's),
   - `COOKIE_SECURE=true`,
   - `ADMIN_USERNAME` and `ADMIN_PASSWORD` (a strong password, so the instance is never reachable with `admin`/`admin`),
   - `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD`.
4. Leave `minio` without a domain. Persistent volumes (`app-data`, `minio-data`) are created by Coolify automatically.

WebSockets (`/ws/yjs/*`, `/ws/lsp/*`) and the MCP endpoint (`/mcp`) work through Coolify's proxy without extra configuration. Run admin commands from the service's terminal (`bun run admin list-users`).

### Private deployment on your tailnet (Tailscale)

`docker-compose.tailscale.yml` runs the whole stack **without publishing anything**: a `tailscale` sidecar joins your tailnet and `tailscale serve` proxies `https://typst-collab.<your-tailnet>.ts.net` to the app. Only devices on your tailnet (and allowed by your ACLs) can reach it, including WebSockets (`/ws/*`) and the MCP endpoint (`/mcp`, so agents on your tailnet can connect to `https://typst-collab.<your-tailnet>.ts.net/mcp`).

```bash
TS_AUTHKEY=tskey-auth-xxxxxxxx docker compose -f docker-compose.tailscale.yml up -d --build
```

1. Create an auth key at <https://login.tailscale.com/admin/settings/keys> (reusable is convenient; if the key is tagged also set `TS_EXTRA_ARGS=--advertise-tags=tag:typst-collab`).
2. In the Tailscale admin console enable **MagicDNS** and **HTTPS certificates** (DNS page). No certificates / no HTTPS? Use the HTTP variant: `TS_SERVE_PROTO=http` (served at `http://typst-collab.<tailnet>.ts.net`; some browser features such as the installable app and Keyboard Lock need HTTPS; keep `COOKIE_SECURE` on `auto`).
3. Set in `.env`: `PUBLIC_URL=https://typst-collab.<your-tailnet>.ts.net` and `COOKIE_SECURE=true`, change the MinIO credentials, and consider `ADMIN_PASSWORD`.
4. Open the node's URL from any device on your tailnet and sign in. Collaborators' presence shows their Tailscale IPs.

**Accounts still apply** in this edition. `TRUST_PROXY` defaults to `1` here because the sidecar is the single proxy in front of the app, so the client address is taken from the forwarded headers it adds (`PUBLIC_URL` and `COOKIE_SECURE=true` are recommended because they make login and the cookie flags independent of which forwarding headers arrive). Tailscale's own identity headers (`Tailscale-User-Login`, ...) are **not** used for authentication. With `AUTH_MODE=none` everyone who may reach the node can edit everything, so use ACLs/tags.

Variables: `TS_AUTHKEY` (required), `TS_HOSTNAME` (default `typst-collab`), `TS_EXTRA_ARGS`, `TS_SERVE_PROTO` (`https`|`http`), `TAILSCALE_IMAGE`. Node state lives in the `tailscale-state` volume, so the key is only needed on first start. The sidecar uses userspace networking (no `/dev/net/tun`, no extra capabilities), so it also runs under Coolify: use this file as the compose file and do **not** assign any domain to a service (Coolify would then publish it through its proxy). The app listens on port 3000 in this file (`APP_INTERNAL_PORT` is not used). The data volumes are the same as the plain compose file (`name: typst-collab`), so you can switch between the two.

### Behind your own reverse proxy

Caddy, nginx and the required headers: [`docs/OPERATIONS.md`](docs/OPERATIONS.md#reverse-proxy-and-tls).

## Backup and restore

All state is in two named volumes (`<project>_app-data`, `<project>_minio-data`): SQLite (accounts, projects, Yjs history, versions, audit log) in `app-data`, and the asset blobs in `minio-data`. Stop the app, tar both volumes, start the app; commands for volume snapshots, restoring and an S3 mirror are in [`docs/OPERATIONS.md`](docs/OPERATIONS.md#backup-and-restore). Individual projects can also be exported from the UI as ZIP (files and assets only) and re-imported on the home page. Backups contain hashed passwords and tokens: see [Security](#security).

## Upgrading

```bash
git pull
docker compose up -d --build        # rebuilds the image, keeps volumes
```

Data lives in volumes and survives rebuilds; schema migrations run automatically at start and are append-only. **Take a [backup](#backup-and-restore) first.** Changing `TYPST_VERSION` / `TINYMIST_VERSION` only needs a rebuild of the `app` image.

**From the pre-accounts version:**

- **Keep the old behaviour:** set `AUTH_MODE=none` before the first start of the new version. Nothing else changes.
- **Use accounts (default):** the first start creates the administrator and **assigns every existing project to them**. Sign in as `admin`/`admin` (or your `ADMIN_*`), choose a password, create accounts, and use *Admin > Projects > Transfer* to give projects to their people (versions, comments and authorship stay).
- After switching to accounts, browsers need to sign in and **MCP agents need tokens** (they get `401` until configured, see [MCP](docs/MCP.md)).
- Switching back to `none` is safe (users, shares and tokens are hidden, not deleted). Downgrading to the old code is not supported in place: restore your pre-upgrade backup. More in [`docs/OPERATIONS.md`](docs/OPERATIONS.md#upgrading).

### End-to-end tests

`e2e/` holds a Playwright suite that starts its own MinIO, servers and data dir on random ports (nothing of your dev stack is touched).

    bun run e2e:install   # once: dependencies + Chromium
    bun run e2e:smoke     # fast @smoke subset (about 35 s)
    bun run e2e           # full suite, both auth modes (about 45 s)
    bun run e2e:ui        # Playwright UI mode

Needs docker (or `E2E_S3_ENDPOINT`), `typst`/`tinymist` from `.tools` (`scripts/fetch-tools.sh`) and ideally the font pack
(`scripts/fetch-fonts.sh`). Details, CI jobs and how to add tests: [e2e/README.md](e2e/README.md).

## Troubleshooting

| Symptom | Fix |
|---|---|
| Every call answers `403 setup_required` / "Choose a new password" | The default `admin`/`admin` password is still in place: sign in and change it. Forgot it already? `docker compose exec app typst-collab-admin reset-password admin` |
| Locked out, `429 too_many_attempts` | Wait for the countdown, or reset the password with the CLI (clears the lockout). Behind a proxy set `TRUST_PROXY` so users are not counted as one address |
| Login "works" but you are signed out immediately (cookie not set) | `Secure` cookie over plain HTTP (`COOKIE_SECURE=true` with an `http://` URL; browsers drop it). Use HTTPS or `COOKIE_SECURE=auto` |
| `403 bad_origin` behind a proxy | Set `PUBLIC_URL` to the URL users type and `TRUST_PROXY=1`; make the proxy pass `Host` / `X-Forwarded-Host`; extra origins go in `ALLOWED_ORIGINS` |
| `429 rate_limited`, "too many editor sessions", `503 busy` | Rate limits and caps ([Configuration](docs/CONFIGURATION.md)): wait for `Retry-After`, close editor tabs, or raise the limit (admin settings) |
| "Storage full" / `quota_exceeded` | The owner reached 100 % of their storage: free space (delete assets and old versions) or raise the limit in *Admin > Users* |
| Share and invite links show the wrong host | Set `PUBLIC_URL` |
| `app` crash-loops after a config change | `docker compose logs app`: an invalid value stops the server with `Invalid <NAME>: ...` |
| Port in use / MinIO or S3 errors / fonts / packages / preview differs from PDF | See the full table in [`docs/OPERATIONS.md`](docs/OPERATIONS.md#troubleshooting) |

Logs: `docker compose logs -f app`. Health: `curl http://localhost:3000/api/health`; `GET /api/auth/config` shows the mode and whether setup is pending.

## Performance

- The web build ships **brotli sidecars** created at image build time: the 28 MB Typst WebAssembly is served as about 7 MB, with `ETag`, `Range` and streaming, and the server does not compress anything at start-up. Behind a CDN, cache `/assets/*` and `/typst-fonts/*` only (never `/api`, `/mcp`, `/ws` or the share/invite pages).
- Compiles and language servers are what limit a host: every editor tab runs one `tinymist` process (about 65-95 MB). `LSP_MAX_SESSIONS` (40) caps them server-wide, `COMPILE_QUEUE_MAX` (64) and `COMPILE_QUEUE_TIMEOUT_S` (45) bound the compile queue (overflow answers `503 busy` immediately), `MAX_COMPILES_PER_USER` / `MAX_LSP_PER_USER` keep one person from taking all slots, a websocket peer that stops reading is dropped after `WS_MAX_BUFFERED_MB`, and `APP_MEM_LIMIT` bounds the container. Raise `APP_MEM_LIMIT` before `LSP_MAX_SESSIONS` for more concurrent editors. Run a single app instance (limits and lockouts are per process).
- Details and measurements: [`docs/OPERATIONS.md`](docs/OPERATIONS.md#performance), [Load tests](#load-tests).

## Architecture

```mermaid
flowchart LR
  subgraph Browser["Browser (many users)"]
    CM["CodeMirror 6 editor"]
    WASM["typst.ts WASM<br/>live preview"]
    YC["Yjs doc + awareness"]
  end
  Agent["AI agent<br/>(Claude, Cursor, ...)"]

  subgraph App["app container (Bun + Hono)"]
    REST["REST /api"]
    YWS["/ws/yjs<br/>y-websocket"]
    LSPB["/ws/lsp<br/>LSP bridge"]
    MCP["/mcp<br/>Streamable HTTP"]
    SQL[("SQLite<br/>metadata, Yjs log, versions")]
    WS[("workspaces + package cache<br/>/data")]
    TY["typst CLI<br/>PDF / PNG export"]
    TM["tinymist<br/>one process per editor tab"]
  end

  subgraph MinIO["minio container"]
    S3[("S3 bucket<br/>assets, content-addressed")]
  end

  Pkg["packages.typst.org"]

  CM <--> YC
  YC <-->|"CRDT updates"| YWS
  CM <-->|"LSP JSON-RPC"| LSPB
  WASM -->|"packages (proxy + cache)"| REST
  CM -->|"uploads, export"| REST
  Agent -->|"MCP tools"| MCP
  YWS --- SQL
  MCP --> SQL
  REST --> S3
  REST --> TY
  MCP --> TY
  LSPB --> TM
  TY --- WS
  TM --- WS
  REST -->|"on cache miss"| Pkg
```

- **Text files** live only in the project's Yjs document (persisted in SQLite). **Assets** (images, fonts, PDFs) are content-addressed blobs in S3.
- The server keeps an on-disk **workspace** per open project, in sync with the live document, for the `typst` CLI and tinymist.
- The **browser compiler** decides which Typst version users see while editing; the server's `typst` CLI and `tinymist` are pinned to the same version (see [Typst version pinning](#typst-version-pinning)).
- **Accounts** (`AUTH_MODE=accounts`): users, sessions, project members, share links, invites, token hashes, usage and the audit log live in the same SQLite database; one policy table decides every REST route, both websockets and every MCP tool. Yjs documents and the S3 layout are unchanged. See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md#auth-layer-appsserversrcauth) and [`docs/AUTH.md`](docs/AUTH.md).

## Toolchain, MinIO image and fonts

### Typst version pinning

The browser preview runs Typst as WebAssembly via `@myriaddreamin/typst.ts`. The server-side `typst` CLI (PDF export, MCP compile/render) and `tinymist` (language server) must be the **same Typst version**, otherwise the preview, the diagnostics and the exported PDF can disagree.

| Component | Version | Typst version |
|---|---|---|
| `@myriaddreamin/typst.ts` (latest stable on npm) | 0.7.0 | **0.14.2** |
| `typst` CLI | 0.14.2 | 0.14.2 |
| `tinymist` | v0.14.20 (last release of the 0.14 line) | bundles 0.14.2 |

Newer Typst releases exist (0.15.x with tinymist 0.15.x), but the browser compiler is the limiting factor. To upgrade, bump `@myriaddreamin/typst.ts` in `apps/web`, then set a matching pair in `scripts/versions.env` (the single place; or override via `.env`) and rebuild: `docker compose build --no-cache app && docker compose up -d`. The tinymist release notes / `Cargo.lock` tell you which Typst version a tinymist release bundles. The running version is shown in `/api/config`.

### MinIO image

MinIO stopped publishing community Docker images: `minio/minio` on Docker Hub and `quay.io/minio/minio` are gone, and the GitHub repository is archived (source-only distribution). The compose file therefore defaults to the **last Bitnami build of MinIO** (`bitnamilegacy/minio`, MinIO release 2025-07-23, multi-arch, frozen and no longer updated). It speaks the S3 API fine, which is all the app needs. Caveats:

- It receives **no security updates**; keep it on the internal network (the S3 port is not published by default).
- The community console of recent MinIO releases is reduced to administration (users, buckets, settings) and has no object browser; use `mc` for browsing objects.

Alternatives: set `MINIO_IMAGE` to your own mirror/build (`go build` from [github.com/minio/minio](https://github.com/minio/minio) at a release tag works; the `minio` service uses `entrypoint: minio` and mounts its volume at `/bitnami/minio/data`, adapt if your image differs), or use any other S3 server as described above.

### Fonts

The image ships a preloaded **font pack**, so documents using common families compile without `unknown font family` warnings, on the server (PDF export, MCP, language server) and in the browser preview. The fonts are fetched and checksum-verified while the image is built (they are not stored in git); licences are in [`FONTS-LICENSES.md`](FONTS-LICENSES.md) and in `/usr/share/fonts/typst-collab/licenses/`. Almost everything is SIL OFL 1.1 or the GUST Font License (Roboto: Apache 2.0).

| Pack | Image growth | Contents |
|---|---|---|
| `basic` (default) | about 170 MB, about 400 files | **New Computer Modern** (Roman and Book 10/08, **Sans**, Mono, Math, Sans Math), Latin Modern (incl. Caps, Math), TeX Gyre (+ Math), Libertinus (Serif, Sans, Mono, Math), STIX Two (Text, Math), Inter, Noto Sans / Serif / Sans Mono / Math / Symbols / Color Emoji, Noto Sans CJK SC (Regular, Bold), Source Serif 4, Source Sans 3, Source Code Pro, JetBrains Mono, Fira Code, Fira Sans, EB Garamond, Cormorant Garamond, Lato, Roboto, Lora, Merriweather, IBM Plex Sans / Serif / Mono |
| `full` | about 250 MB, about 680 files | everything in `basic`, plus all Noto scripts (Arabic, Devanagari, Thai, ...), Inter Display, and the complete Noto Sans / Serif CJK collections (SC, TC, JP, KR, HK; Regular and Bold) instead of the single SC OTF |

Choose at build time: `FONT_PACK=full docker compose up -d --build` (or set `FONT_PACK=full` in `.env`). Only `.ttf`, `.otf` and `.ttc` are used (Typst does not read WOFF). Family names are the ones Typst uses (`font: "New Computer Modern Sans"`); the list is available at `GET /api/fonts/default` and the files at `/api/fonts/files/<file>`.

Project fonts (the `fonts/` folder of a project) take precedence over the pack when family names collide. For local development run `scripts/fetch-fonts.sh [basic|full]` (needs Docker; installs into `.tools/fonts`, picked up automatically). The pack recipe is [`scripts/font-pack.sh`](scripts/font-pack.sh); checksums of the upstream downloads are in `scripts/fonts.sha256` (a rolling upstream such as CTAN can change; review the change, then re-run with `FONTS_UPDATE_SUMS=1` to refresh them).

## Development

Requirements: [Bun](https://bun.sh) (1.3+), Docker (for MinIO).

```bash
bun install
scripts/dev.sh run      # starts MinIO (docker), fetches typst + tinymist + the font pack into .tools/, runs `bun run dev`
# the dev script runs the server with AUTH_MODE=none (no sign-in) unless you set it:  AUTH_MODE=accounts scripts/dev.sh run
```

or step by step:

```bash
scripts/fetch-tools.sh                          # typst + tinymist (pinned versions) -> .tools/
scripts/fetch-fonts.sh                          # font pack (via docker) -> .tools/fonts   (FONT_PACK=full for the big one)
scripts/dev.sh up                               # MinIO with the S3 API on localhost:9000 + bucket
eval "$(scripts/dev.sh env)"                    # PATH, S3_*, TYPST_BIN, ...
bun run dev                                     # server (watch) + web (vite)
```

| Command | What |
|---|---|
| `bun run dev` / `dev:server` / `dev:web` | Run everything / server only / web only |
| `bun run build` | Build the SPA to `apps/web/dist` |
| `bun run typecheck` | Type-check all workspaces |
| `bun run test` | Run tests |
| `scripts/dev.sh down [-v]` | Stop dev MinIO (`-v` deletes its data: the `typst-collab-dev_minio-data` volume only) |

The dev stack runs as its **own compose project, `typst-collab-dev`** (`-p` in `scripts/dev.sh` and `name:` in `docker-compose.dev.yml`) with its own containers and volumes (`typst-collab-dev_minio-data`). It is independent of the production stack `typst-collab`, so running or tearing down (`down -v`) one can never touch the other's data. Note that the dev server keeps project metadata in `./data` (SQLite) and blobs in MinIO: if you delete the MinIO volume but keep `./data`, assets are reported as missing (re-upload them) until you also reset `./data`. Both stacks publish MinIO console port 9001 by default; set `MINIO_CONSOLE_PORT` in `.env` if you run them side by side.

### Load tests

[`scripts/loadtest/`](scripts/loadtest) holds standalone load / performance scripts (static assets, Yjs editing under load, compile queue, tinymist sessions, ZIP import, stalled peers, browser timings). They are not a workspace package and not part of the Docker image. Each script starts its **own** server on port 3500 (never 3000/5173/9000) against a throw-away S3 bucket:

```bash
(cd scripts/loadtest && bun install)                # once (yjs, y-protocols, playwright-core, fflate)
eval "$(scripts/dev.sh env)"                        # PATH, TYPST_BIN, TINYMIST_BIN, S3_* (use a throw-away bucket: S3_BUCKET=loadtest-$RANDOM)
export WEB_DIST_DIR=$PWD/apps/web/dist              # a built SPA (bun run build)
bun scripts/loadtest/static-bench.ts cold           # one script per topic; see the header comment of lib.ts for the list and the env switches
bun scripts/loadtest/compile-lsp-bench.ts --only compile,lsp
bun scripts/loadtest/ws-slow-bench.ts               # peers that stop reading
```

`LT_SRC=<other checkout>` runs the same script against another revision (before/after); `LT_DOCKER=1` runs the server in a Linux container. Results go to `LT_RESULTS_DIR` (default `../results` next to the repo).

Layout: `packages/shared` (types, path rules, Yjs layout), `apps/server` (Hono server; `core`, `compile`, `mcp`, `lsp`), `apps/web` (React + Vite). Details: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Review, activity and export APIs

- **Comments / suggestions / pins** live in the project's Y.Doc; agents use the MCP tools `list_comments`, `add_comment`, `reply_to_comment`, `resolve_comment`, `accept_suggestion`, `reanchor_comment` and `get_activity`. `list_comments needsResponse:true` lists only the threads that are waiting for the agent. Write tools report any comment whose anchored text was changed or deleted.
- **Agent editing helpers**: `replace_lines` (takes guards against stale line numbers), `insert_text`, `move_lines` (moves a block, even into a new file, and the comments on it move too), `locate` (finds the page, number and caption of a label, and the pages of its references), and `document_outline`.
- **Activity feed**: `GET /api/projects/:id/activity?limit=50&before=<ts>` and the live SSE stream `GET /api/projects/:id/activity/stream` (sends heartbeats every 20 s and `X-Accel-Buffering: no`; behind nginx also set `proxy_buffering off` and `proxy_read_timeout` above 20 s).
- **Agent sessions**: before an MCP agent's first edit, the server saves a `Before <agent>` version (kind `agent`), so humans can review or undo everything the agent changed.
- **Exports**: `export.pdf?standard=a-2b&tagged=1&pages=1-3` (supported standards: `GET /api/projects/:id/export-options`), `export.png.zip?ppi=144`, `export.svg.zip`.
- **Citation lookup**: `GET /api/cite/lookup?q=<DOI | arXiv id/URL | ISBN>` returns BibTeX. The server needs outbound HTTPS to `api.crossref.org`, `export.arxiv.org` and `openlibrary.org` for this. Without it the endpoint answers 502/504, and results are cached for 24 h in `/data/cite-cache`.

## License

typst-collab is free software, licensed under the **GNU Affero General Public License v3.0 or later** (`AGPL-3.0-or-later`), see [`LICENSE`](LICENSE). In short: you may run, study, modify and share it. If you run a **modified** version as a network service, you must offer the source of your modified version to its users. Running an unmodified copy for your team puts no obligations on you, and the documents you write with it are yours and are not covered by the licence.

Built by shedaniel, with Claude. Copyright (C) 2026 shedaniel.

Third-party components keep their own licences: the Typst compiler and tinymist (Apache-2.0), npm dependencies (mostly MIT/ISC/BSD/Apache-2.0/MPL-2.0; the Hunspell dictionaries loaded on demand by the spell checker are GPL/LGPL/MPL/BSD-style), the fonts in the font pack ([`FONTS-LICENSES.md`](FONTS-LICENSES.md), OFL-1.1 / GUST / Apache-2.0 / Bitstream Vera), and MinIO, which runs as a separate service (AGPL-3.0).
