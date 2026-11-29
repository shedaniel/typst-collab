<img src="assets/icon.svg" width="64" height="64" alt="">

# typst-collab

**A self-hosted, real-time collaborative [Typst](https://typst.app) editor.** Open a project, share the link, and edit together: live cursors, a vector live preview that updates as you type, and full language-server intelligence. Built for teams on an internal network, and for AI agents too: every project is also reachable through an MCP server.

> **Accounts are on by default** (`AUTH_MODE=accounts`, see [Accounts](#accounts)); the first administrator is `admin`/`admin` and must change the password at first sign-in. With `AUTH_MODE=none` there is no authentication: anyone who can reach the server can read, edit and delete every project, so run that only on a trusted internal network or behind a VPN. See [Security](#security). (The web UI does not have the sign-in screens yet; use `AUTH_MODE=none` for the browser until it does.)

![Editing a report together: three collaborators, live preview following the cursor](docs/screenshots/workspace-light.png)

More in [Screenshots](#screenshots).

## Features

- **Real-time collaboration** on a Yjs CRDT: multi-cursor editing, selections, "who is in which file" presence. Each browser session gets a random name, avatar and colour (editable); collaborators' IP addresses are shown on hover.
- **Editor**: CodeMirror 6 with Typst syntax highlighting and the **tinymist** language server (completion, diagnostics, hover, signature help, outline, go to definition, rename, formatting).
- **Live preview**: Typst compiled to WebAssembly in the browser (`@myriaddreamin/typst.ts`), incremental vector rendering, compile errors surfaced in place.
- **Projects**: open project list, templates (article, report, CV, letter, slides, ...), ZIP import/export, PDF export, images / fonts / PDFs as assets stored in S3 (MinIO).
- **Version history**: automatic and named snapshots, diff view, one-click restore.
- **Packages and fonts**: `@preview` packages are proxied and cached by the server. A preloaded [font pack](#fonts) (New Computer Modern Sans/Mono/Math, Libertinus, Inter, Noto incl. CJK and emoji, STIX Two, Source/Fira/IBM Plex families, ...) plus custom fonts per project.
- **AI agents over MCP**: a Streamable-HTTP MCP endpoint (`/mcp`) to read and edit files, compile, and *see* rendered pages as images. Agent edits appear live to human collaborators.
- **Single `docker compose up`**: app, MinIO and bucket bootstrap included. Multi-arch images (amd64 and arm64).

## Quick start

Requirements: Docker with the Compose plugin (v2.20+).

```bash
git clone <this repo> typst-collab && cd typst-collab
cp .env.example .env        # optional but recommended: change the MinIO credentials
docker compose up -d --build
```

Open <http://localhost:3000>. The first build downloads the Typst toolchain and the font pack and compiles the web app, so it takes a few minutes (about 6 minutes on a fast connection; the image is about 830 MB). Later rebuilds reuse the cached layers.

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

## Screenshots

| | |
|---|---|
| ![Project list](docs/screenshots/home-light.png) **Projects** (light) | ![Project list, dark](docs/screenshots/home-dark.png) **Projects** (dark) |
| ![Workspace](docs/screenshots/workspace-light.png) **Workspace**: file tree, editor with collaborators' cursors, live preview | ![Workspace, dark](docs/screenshots/workspace-dark.png) **Workspace** (dark) |
| ![Completion](docs/screenshots/completion.png) **Language server**: tinymist completion and signature help | ![Comments](docs/screenshots/comments.png) **Comments**: threads anchored to text, replies |
| ![Insert table](docs/screenshots/table-dialog.png) **Insert table** dialog | ![Symbol palette](docs/screenshots/math-palette.png) **Math and symbol palette** |
| ![Page diff](docs/screenshots/versions-diff.png) **Version history**: rendered page diff against a named version | ![Agent review](docs/screenshots/agent-review.png) **Agent review**: what an MCP agent changed, with revert |
| ![Export](docs/screenshots/export-dialog.png) **Export**: PDF/A, PDF/UA, page ranges, PNG and SVG | ![Connect an AI agent](docs/screenshots/mcp-dialog.png) **Connect an AI agent** (MCP) |
| ![Presentation mode](docs/screenshots/presentation.png) **Presentation mode** (slides template) | ![About](docs/screenshots/about.png) **About** |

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

## Configuration

Everything is configured through environment variables; with Docker Compose put them in `.env` (see [`.env.example`](.env.example)). All have defaults.

| Variable | Default | Description |
|---|---|---|
| `APP_PORT` | `3000` | Host port for the web UI / API / MCP (published by `docker-compose.override.yml`, i.e. plain `docker compose up`) |
| `APP_INTERNAL_PORT` | `3000` | Port the server listens on inside the container. Reverse proxies / Coolify route to this port |
| `PUBLIC_URL` | _(empty)_ | Public base URL, used for the "Connect AI agent" snippets and PDF links, e.g. `http://typst.lan:3000` |
| `AUTH_MODE` | `accounts` | `accounts`: sign-in and per-project roles ([Accounts](#accounts)). `none`: no authentication at all, anyone who can reach the server can edit everything |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | `admin` / _(empty)_ | First start only: the administrator account. Without a password it is `admin`/`admin` and must be changed at the first sign-in |
| `REGISTRATION` | `closed` | `closed` (admins create accounts) / `invite` (invite links) / `open` (anyone can register). Runtime-changeable by admins |
| `ALLOWED_ORIGINS` | _(empty)_ | Extra browser origins (comma separated) allowed to call the API and open websockets, besides the page's own origin and `PUBLIC_URL` |
| `COOKIE_SECURE` | `auto` | Session cookie `Secure` + `__Host-` prefix: `auto` (when the request is https), `true`, `false` |
| `TRUST_PROXY` | `1` (compose files, behind a proxy) / `0` (bare, and plain `docker compose up`: the override publishes the port directly) | Number of reverse proxies in front of the app whose `X-Forwarded-*` headers are trusted. Use `0` if the container is reachable directly |
| `SHOW_IPS` | `everyone` | Who sees other people's IP addresses: `everyone` / `admins` / `none` |
| `ALLOW_PRIVATE_FETCH` | `false` (`true` with `AUTH_MODE=none`) | Let the MCP `upload_asset` URL fetch reach private/LAN addresses (loopback and metadata addresses are always blocked) |
| `ALLOW_GUEST_EDIT_LINKS` | `true` | Guests of a share link may get the editor role (otherwise editor links need `requireAccount`) |
| `GUEST_EXPORT` | `true` | Guests of a share link may export (PDF/PNG/SVG/ZIP) |
| `USERS_CAN_INVITE` | `false` | Non-admin users may create invite links (with `REGISTRATION=invite` or `open`) |
| `MAX_LINKS_PER_PROJECT` | `20` | Active share links per project |
| `DEFAULT_USER_STORAGE_MB` | `1024` | Storage per user (unique blobs + text + versions of what they own). At 100 % uploads/imports/copies/new projects are refused, text edits continue until 110 %. `0` = unlimited. Per-user override in the admin API |
| `DEFAULT_USER_MAX_PROJECTS` | `0` | Projects one user may own (`0` = unlimited) |
| `MAX_PROJECT_MB` | `0` | Size of one project (`0` = unlimited) |
| `MAX_UPLOAD_MB` | `100` | One uploaded file |
| `MAX_FILES_PER_PROJECT` | `500` | Text files + assets per project (folders and `@preview` packages do not count; bigger projects are grandfathered) |
| `MAX_DOC_MB` | `64` | Text bytes of one live document |
| `MAX_COMPILES_PER_USER` | `2` | Concurrent compiles/exports per user (REST and MCP) |
| `MAX_LSP_PER_USER` | `4` | Language-server connections per user |
| `MAX_WS_PER_IP` | `40` | Websocket connections per client address (set `TRUST_PROXY` correctly behind a proxy) |
| `RATE_LIMIT_API_PER_MIN` | `600` | API requests per minute per account / guest / address |
| `RATE_LIMIT_HEAVY_PER_MIN` | `30` | Compile / export / render requests per minute |
| `RATE_LIMIT_MCP_PER_MIN` | `300` | `/mcp` requests per minute per API token |
| `MAX_TOKENS_PER_USER` | `20` | Active API tokens per account |
| `MAX_ZIP_MB` | `256` | Largest ZIP archive accepted for import (compressed size; the content limits of [Limits](docs/AUTH.md#10-limits-and-quotas) still apply). The upload is spooled to `<DATA_DIR>/tmp`, not held in memory |
| `LSP_MAX_SESSIONS` | `40` | Language servers (one `tinymist` process, ~65-95 MB each) running at once across all users; over it the websocket closes with `1013` and the editor retries. `0` = unlimited. Both auth modes. Next to the per-user `MAX_LSP_PER_USER` (close `4429`) |
| `COMPILE_QUEUE_MAX` | `64` | Compiles/exports/renders allowed to wait for a free compiler slot; the next one gets `503 busy` + `Retry-After`. `0` = unbounded. A request whose client disconnects leaves the queue |
| `COMPILE_QUEUE_TIMEOUT_S` | `45` | Longest a compile may wait for a slot before `503 busy`. `0` = no timeout |
| `WS_MAX_BUFFERED_MB` | `8` | Unsent bytes tolerated per websocket peer (plus the biggest message it was sent); a peer that stops reading is closed with `4408 slow_consumer` (it reconnects and resyncs). `0` = no cap |
| `APP_MEM_LIMIT` | `2g` | Memory limit of the app container |
| `MINIO_ROOT_USER` | `typstcollab` | MinIO root user (also used as the app's S3 access key by default). **Change it.** |
| `MINIO_ROOT_PASSWORD` | `change-me-minio-secret` | MinIO root password (min. 8 chars). **Change it before first start.** |
| `MINIO_CONSOLE_PORT` | `9001` | Host port for the MinIO console |
| `MINIO_API_PORT` | `9000` | Host port for the S3 API; only used if you uncomment the mapping in `docker-compose.override.yml` |
| `MINIO_MEM_LIMIT` | `1g` | Memory limit of the MinIO container |
| `MINIO_IMAGE` / `MC_IMAGE` | `docker.io/bitnamilegacy/minio:2025.7.23-debian-12-r5` | S3 server image, and the image providing `mc` for bucket creation (see [MinIO image](#minio-image)) |
| `S3_ENDPOINT` | `http://minio:9000` | S3 endpoint the app talks to |
| `S3_REGION` | `us-east-1` | S3 region |
| `S3_BUCKET` | `typst-collab` | Bucket name (created privately by `minio-init`) |
| `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` | `MINIO_ROOT_*` | S3 credentials |
| `S3_FORCE_PATH_STYLE` | `true` | Path-style addressing (required for MinIO) |
| `PACKAGE_CACHE_DIR` | `/data/packages` | Cache of `@preview` package archives served to browsers |
| `TYPST_VERSION` / `TINYMIST_VERSION` | `0.14.2` / `0.14.20` | **Build-time**: toolchain versions baked into the image. Defaults live in [`scripts/versions.env`](scripts/versions.env) |
| `FONT_PACK` | `basic` | **Build-time**: `basic` or `full`, see [Fonts](#fonts) |
| `FONT_DIR` | `/usr/share/fonts/typst-collab` | Directory of the font pack (passed to `typst`/`tinymist` as `--font-path`, listed at `/api/fonts/default`). Set in the image; in development `<repo>/.tools/fonts` is used if it exists; empty disables the pack |
| `EXTRA_FONT_PACKAGES` | _(empty)_ | **Build-time**: extra apt font packages installed as system fonts, e.g. `fonts-noto-cjk-extra` |

Set inside the image (rarely changed): `PORT=3000`, `DATA_DIR=/data`, `WEB_DIST_DIR=/app/apps/web/dist`, `FONT_DIR`, `TYPST_BIN`, `TINYMIST_BIN`. The app image runs as a non-root user (`bun`), under `tini`, with a health check on `/api/health`.

Using an external S3 (AWS S3, Cloudflare R2, Garage, SeaweedFS, ...): set all `S3_*` variables in `.env`, create the bucket yourself, and start only the app: `docker compose up -d --build --no-deps app`.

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

## Fonts

The image ships a preloaded **font pack**, so documents using common families compile without `unknown font family` warnings, on the server (PDF export, MCP, language server) and in the browser preview. The fonts are fetched and checksum-verified while the image is built (they are not stored in git); licences are in [`FONTS-LICENSES.md`](FONTS-LICENSES.md) and in `/usr/share/fonts/typst-collab/licenses/`. Almost everything is SIL OFL 1.1 or the GUST Font License (Roboto: Apache 2.0).

| Pack | Image growth | Contents |
|---|---|---|
| `basic` (default) | about 170 MB, about 400 files | **New Computer Modern** (Roman and Book 10/08, **Sans**, Mono, Math, Sans Math), Latin Modern (incl. Caps, Math), TeX Gyre (+ Math), Libertinus (Serif, Sans, Mono, Math), STIX Two (Text, Math), Inter, Noto Sans / Serif / Sans Mono / Math / Symbols / Color Emoji, Noto Sans CJK SC (Regular, Bold), Source Serif 4, Source Sans 3, Source Code Pro, JetBrains Mono, Fira Code, Fira Sans, EB Garamond, Cormorant Garamond, Lato, Roboto, Lora, Merriweather, IBM Plex Sans / Serif / Mono |
| `full` | about 250 MB, about 680 files | everything in `basic`, plus all Noto scripts (Arabic, Devanagari, Thai, ...), Inter Display, and the complete Noto Sans / Serif CJK collections (SC, TC, JP, KR, HK; Regular and Bold) instead of the single SC OTF |

Choose at build time: `FONT_PACK=full docker compose up -d --build` (or set `FONT_PACK=full` in `.env`). Only `.ttf`, `.otf` and `.ttc` are used (Typst does not read WOFF). Family names are the ones Typst uses (`font: "New Computer Modern Sans"`); the list is available at `GET /api/fonts/default` and the files at `/api/fonts/files/<file>`.

Project fonts (the `fonts/` folder of a project) take precedence over the pack when family names collide. For local development run `scripts/fetch-fonts.sh [basic|full]` (needs Docker; installs into `.tools/fonts`, picked up automatically). The pack recipe is [`scripts/font-pack.sh`](scripts/font-pack.sh); checksums of the upstream downloads are in `scripts/fonts.sha256` (a rolling upstream such as CTAN can change; review the change, then re-run with `FONTS_UPDATE_SUMS=1` to refresh them).

## Connecting AI agents (MCP)

The server speaks MCP over Streamable HTTP at `http://HOST:3000/mcp`. Tools cover projects, files (read / write / search / edit), assets, compile with diagnostics, **rendering pages to PNG so the agent can see the result**, PDF export links, versions and comments. The in-app "Connect AI agent" dialog shows ready-to-copy snippets using `PUBLIC_URL`.

* **`AUTH_MODE=none`:** the endpoint is open; the agent's name comes from the client (`X-Collab-Name` header or the MCP `clientInfo`).
* **Accounts mode:** every agent authenticates with a personal **API token**. Create one under *Account > API tokens* (or `POST /api/account/tokens`): choose a **label** (it becomes the agent's name, e.g. `claude-code (agent)`), a **scope** (`read`: reading, compiling and rendering only; `write`: everything your account may do), optionally **one project** to restrict it to, and an expiry. The `tcp_...` secret is shown **once**; revoke it any time. An agent can only do what its owner may do *right now* (remove someone from a project and their agents lose it at once), edits and comments are attributed to `<label> (agent)` with the owner shown next to the name, and the owner's storage quota is used. Admins can list and revoke everybody's tokens. Tokens only work on `/mcp` (not on the REST API) and are rate limited (`RATE_LIMIT_MCP_PER_MIN`).

**Claude Code**

```bash
# AUTH_MODE=none
claude mcp add --transport http typst-collab http://HOST:3000/mcp

# accounts mode (token from Account > API tokens)
claude mcp add --transport http typst-collab http://HOST:3000/mcp --header "Authorization: Bearer tcp_XXXXXXXX"
```

**Claude Desktop / Cursor / other clients** (JSON config; clients without native HTTP support can bridge with `mcp-remote`):

```json
{
  "mcpServers": {
    "typst-collab": {
      "url": "http://HOST:3000/mcp",
      "headers": { "Authorization": "Bearer tcp_XXXXXXXX" }
    }
  }
}
```

```json
{
  "mcpServers": {
    "typst-collab": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "http://HOST:3000/mcp", "--allow-http", "--header", "Authorization: Bearer tcp_XXXXXXXX"]
    }
  }
}
```

(Without accounts mode drop the `headers` / `--header` parts.)

## Backup and restore

All state is in two named volumes (`<project>_app-data`, `<project>_minio-data`): SQLite (projects, Yjs history, versions) and workspaces/package cache in `app-data`, and the asset blobs in `minio-data`. **Back up both consistently**: stop the app first, or accept that a live backup may be slightly inconsistent.

**Volume snapshot** (simplest; replace `typst-collab` with your compose project name, see `docker volume ls`):

```bash
docker compose stop app
docker run --rm -v typst-collab_app-data:/data -v "$PWD":/backup alpine \
  tar czf /backup/app-data.tgz -C /data .
docker run --rm -v typst-collab_minio-data:/data -v "$PWD":/backup alpine \
  tar czf /backup/minio-data.tgz -C /data .
docker compose start app
```

Restore: create the (empty) volumes, extract the archives into them with the same `tar xzf` commands, then `docker compose up -d`. To keep file ownership intact, extract as root (the default in the commands above) and avoid `--no-same-owner`.

**S3 mirror** (assets only, can run while live; expose the S3 API port first by uncommenting the `9000` mapping in `docker-compose.override.yml`):

```bash
mc alias set tc http://HOST:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD"
mc mirror --overwrite tc/typst-collab ./backup/typst-collab      # backup
mc mirror --overwrite ./backup/typst-collab tc/typst-collab      # restore
```

Individual projects can also be exported from the UI as ZIP (`/api/projects/:id/export.zip`) and re-imported on the home page.

## Upgrading

```bash
git pull
docker compose up -d --build        # rebuilds the image, keeps volumes
```

Data lives in volumes and survives rebuilds. Before upgrading across versions, take a [backup](#backup-and-restore). Changing `TYPST_VERSION` / `TINYMIST_VERSION` only needs a rebuild of the `app` image.

## Development

Requirements: [Bun](https://bun.sh) (1.3+), Docker (for MinIO).

```bash
bun install
scripts/dev.sh run      # starts MinIO (docker), fetches typst + tinymist + the font pack into .tools/, runs `bun run dev`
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

## Accounts

By default (`AUTH_MODE=accounts`) users sign in; every project has an owner and optional members with a role (editor, commenter, viewer); instance admins see everything. Details and the API: [`docs/AUTH.md`](docs/AUTH.md).

* **First start:** the administrator `admin` / `admin` is created (or `ADMIN_USERNAME` / `ADMIN_PASSWORD`). With the default password the instance is **locked down** until it is changed: only sign-in and the password change work. Projects that existed before (e.g. from `AUTH_MODE=none`) are assigned to the administrator; the admin can transfer them to another account.
* **Accounts** are created by admins (`POST /api/admin/users`, or `docker compose exec app bun run admin create-user <name> [--admin]`; a temporary password is printed and must be changed at first sign-in). Passwords: 10+ characters, stored as argon2id hashes; sessions are server-side, 30 days sliding, `HttpOnly` + `SameSite=Lax` cookies; failed sign-ins are rate limited with lockout.
* **Lost password:** `docker compose exec app bun run admin reset-password <username>` prints a one-time temporary password. `list-users` lists accounts.
* **Behind a proxy:** keep `TRUST_PROXY=1` (default in the compose files) and set `PUBLIC_URL`; the proxy must pass websockets and `X-Forwarded-For`/`-Proto`/`-Host`. Mutating requests and websocket upgrades from other origins are refused (`ALLOWED_ORIGINS` for exceptions).
* **Sharing:** owners create share links (`/s/<token>`: viewer, commenter or editor, optional expiry, max uses, "require account", "allow copy") and add members by username; guests get exactly the link's role and never more. Invite links (`/invite/<token>`) create accounts without e-mail; admins control registration, who may invite, guest edit links and guest export in the admin settings. "Copy to my account" clones a project (files and assets only) for owners/admins and for members the owner allowed. See the API appendix in [`docs/AUTH.md`](docs/AUTH.md).
* **Limits:** every account gets 1 GiB (everything it owns); the admin settings and per-user overrides change that at runtime, admins are exempt, nothing is enforced with `AUTH_MODE=none`. Uploads, ZIP imports (limits apply to the real decompressed size) and copies are refused at 100 % with a clear `quota_exceeded` error naming the owner; editing text continues until 110 %. Rate limits, per-user compile/language-server caps and a per-address websocket cap protect the server. Admins see usage per user and project (`GET /api/admin/users`, `/api/admin/projects`) and the audit log (`GET /api/admin/audit`).
* **MCP** needs an account session for now (API tokens for agents follow); in `none` mode it stays open.
* The web UI does not have the sign-in screens yet: until it does, use `AUTH_MODE=none` for the browser (the dev script sets it by default).

## Security

With `AUTH_MODE=none` typst-collab has **no authentication or authorization**: everyone with network access can read, modify and delete all projects, call the MCP tools and see collaborators' IP addresses. The notes below apply to that mode; with accounts see [Accounts](#accounts).

- Do **not** publish the ports to the internet. Bind to an internal interface if needed (e.g. `"10.0.0.5:3000:3000"` in `docker-compose.override.yml`).
- If you need remote access, put it behind a VPN (WireGuard, Tailscale) or a reverse proxy that authenticates users (OAuth2 Proxy, Authelia, Cloudflare Access, ...). The proxy must pass WebSocket upgrades (`/ws/*`) and set `X-Forwarded-For` (used to display client IPs).
- Change `MINIO_ROOT_PASSWORD` before first start, and do not publish the MinIO ports.
- The image runs as a non-root user; the MinIO image is frozen (see [MinIO image](#minio-image)).

## Private deployment on your tailnet (Tailscale)

`docker-compose.tailscale.yml` runs the whole stack **without publishing anything**: a `tailscale` sidecar joins your tailnet and `tailscale serve` proxies `https://typst-collab.<your-tailnet>.ts.net` to the app. Only devices on your tailnet (and allowed by your ACLs) can reach it, including WebSockets (`/ws/*`) and the MCP endpoint (`/mcp`, so agents on your tailnet can connect to `https://typst-collab.<your-tailnet>.ts.net/mcp`).

```bash
TS_AUTHKEY=tskey-auth-xxxxxxxx docker compose -f docker-compose.tailscale.yml up -d --build
```

1. Create an auth key at <https://login.tailscale.com/admin/settings/keys> (reusable is convenient; if the key is tagged also set `TS_EXTRA_ARGS=--advertise-tags=tag:typst-collab`).
2. In the Tailscale admin console enable **MagicDNS** and **HTTPS certificates** (DNS page). No certificates / no HTTPS? Use the HTTP variant: `TS_SERVE_PROTO=http` (served at `http://typst-collab.<tailnet>.ts.net`; some browser features such as the installable app and Keyboard Lock need HTTPS).
3. Set `PUBLIC_URL=https://typst-collab.<your-tailnet>.ts.net` so the "Connect AI agent" snippets show the right address, and change the MinIO credentials (`.env`).
4. Open the node's URL from any device on your tailnet. Collaborators' presence shows their Tailscale IPs.

Variables: `TS_AUTHKEY` (required), `TS_HOSTNAME` (default `typst-collab`), `TS_EXTRA_ARGS`, `TS_SERVE_PROTO` (`https`|`http`), `TAILSCALE_IMAGE`. Node state lives in the `tailscale-state` volume, so the key is only needed on first start. The sidecar uses userspace networking (no `/dev/net/tun`, no extra capabilities), so it also runs under Coolify: use this file as the compose file and do **not** assign any domain to a service (Coolify would then publish it through its proxy). Use tailnet ACLs/tags to control who may connect: with `AUTH_MODE=none` the app itself has no authentication. The data volumes are the same as the plain compose file (`name: typst-collab`), so you can switch between the two.

## Deploying on Coolify (or any reverse-proxy platform)

`docker-compose.yml` publishes **no host ports**, so it works as-is with Coolify, Traefik, Caddy or Portainer; the host-port mappings live in `docker-compose.override.yml`, which only plain `docker compose up` loads (Coolify runs `docker compose -f docker-compose.yml ...`, which skips it).

1. In Coolify create a **Docker Compose** resource from this repository (compose file: `docker-compose.yml`).
2. Set the domain of the **`app`** service, including the container port, e.g. `https://typst.example.com:3000`. The port after the domain is `APP_INTERNAL_PORT` (default `3000`).
3. To use a different port, set `APP_INTERNAL_PORT` (e.g. `8080`) in the resource's environment variables and use the same number in the domain. The server (`PORT`), the health check and the exposed port all follow it.
4. Set `PUBLIC_URL` to the public URL (e.g. `https://typst.example.com`) so the MCP snippets show the right address, and change `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD`.
5. Leave `minio` without a domain: it only needs to be reachable from `app` inside the compose network. Persistent volumes (`app-data`, `minio-data`) are created by Coolify automatically.

WebSockets (`/ws/yjs/*`, `/ws/lsp/*`) and the MCP endpoint (`/mcp`) work through Coolify's proxy without extra configuration. With `AUTH_MODE=none` there is no authentication; protect the domain with Coolify's access controls, a VPN or an authenticating proxy if it is reachable from outside your network.

## Troubleshooting

- **Port already in use**: set `APP_PORT` / `MINIO_CONSOLE_PORT` in `.env`, then `docker compose up -d`.
- **`app` stays in "waiting" / MinIO errors**: check `docker compose logs minio minio-init`. If you changed `MINIO_ROOT_USER/PASSWORD` *after* the first start, the old credentials are stored in the `minio-data` volume: either change them back, or delete the volume (`docker compose down -v`, destroys data) / change the credentials with `mc admin user`.
- **`access denied` / signature errors from the app**: `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` must match the MinIO root credentials (they default to them). Set `S3_FORCE_PATH_STYLE=true` for MinIO.
- **Preview and exported PDF differ / "unknown function"**: the browser and the server run different Typst versions. Check `TYPST_VERSION` against [Typst version pinning](#typst-version-pinning).
- **`unknown font family: ...`**: the family is not in the [font pack](#fonts) (check `GET /api/fonts/default`) nor in the project's `fonts/` folder. Upload the font files into the project's `fonts/` folder (used by the preview and by the server). Traditional Chinese / Japanese / Korean fonts are in the `full` pack (`FONT_PACK=full docker compose build app`); the `basic` pack has Noto Sans CJK SC (Regular + Bold) only.
- **`@preview` packages fail to download**: the server (and `typst` / `tinymist`) fetch packages from `https://packages.typst.org` on first use, so the app container needs outbound HTTPS (configure the proxy for the container if needed: `HTTPS_PROXY` in `docker-compose.yml`).
- **Air-gapped installs**: pre-seed the caches on a connected machine and copy them into the `app-data` volume:
  - browser-facing proxy cache `PACKAGE_CACHE_DIR` (`/data/packages`): files named `<name>-<version>.tar.gz` fetched from `https://packages.typst.org/preview/` plus `index.json`;
  - server-side `typst` / `tinymist` cache `<PACKAGE_CACHE_DIR>/typst` (`/data/packages/typst`): the layout of `typst`'s own cache (`preview/<name>/<version>/...`; run `typst compile` on a connected machine and copy `~/.cache/typst/packages/`).

  ```bash
  docker run --rm -v typst-collab_app-data:/data -v "$PWD/seed":/seed alpine sh -c \
    'mkdir -p /data/packages/typst && cp -r /seed/packages/. /data/packages/ && cp -r /seed/typst-packages/. /data/packages/typst/ && chown -R 1000:1000 /data'
  ```
- **Logs**: `docker compose logs -f app`. Health: `curl http://localhost:3000/api/health`.

## Review, activity and export APIs

- **Comments / suggestions / pins** live in the project's Y.Doc; agents use the MCP tools `list_comments`, `add_comment`, `reply_to_comment`, `resolve_comment`, `accept_suggestion`, `reanchor_comment` and `get_activity`. `list_comments needsResponse:true` lists only the threads that are waiting for the agent. Write tools report any comment whose anchored text was changed or deleted.
- **Agent editing helpers**: `replace_lines` (takes guards against stale line numbers), `insert_text`, `move_lines` (moves a block, even into a new file, and the comments on it move too), `locate` (finds the page, number and caption of a label, and the pages of its references), and `document_outline`.
- **Activity feed**: `GET /api/projects/:id/activity?limit=50&before=<ts>` and the live SSE stream `GET /api/projects/:id/activity/stream` (sends heartbeats every 20 s and `X-Accel-Buffering: no`; behind nginx also set `proxy_buffering off` and `proxy_read_timeout` above 20 s).
- **Agent sessions**: before an MCP agent's first edit, the server saves a `Before <agent>` version (kind `agent`), so humans can review or undo everything the agent changed.
- **Exports**: `export.pdf?standard=a-2b&tagged=1&pages=1-3` (supported standards: `GET /api/projects/:id/export-options`), `export.png.zip?ppi=144`, `export.svg.zip`.
- **Citation lookup**: `GET /api/cite/lookup?q=<DOI | arXiv id/URL | ISBN>` returns BibTeX. The server needs outbound HTTPS to `api.crossref.org`, `export.arxiv.org` and `openlibrary.org` for this. Without it the endpoint answers 502/504, and results are cached for 24 h in `/data/cite-cache`.
