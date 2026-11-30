# Configuration reference

Everything is configured through environment variables. With Docker Compose put them in `.env` next to `docker-compose.yml` (start from [`.env.example`](../.env.example)); the compose files pass each one through with the default shown here. The server validates its own variables at start-up and **refuses to start** on an invalid value (for example `AUTH_MODE=banana`, `TRUST_PROXY=abc`, a malformed `ALLOWED_ORIGINS` entry or an `ADMIN_PASSWORD` that fails the password policy), so a typo shows up in `docker compose logs app` right away.

Conventions: sizes are in MiB (`_MB`), `0` means unlimited **where stated**, booleans accept `1/true/yes/on` (anything else is false). Values marked *runtime* are only the **defaults**: an administrator can change them later under *Admin > Settings* (stored in the database, they then win over the environment; `GET /api/admin/settings` shows the effective value, the environment default and which keys were overridden).

Back to the [README](../README.md) · see also [Operations](OPERATIONS.md), [MCP](MCP.md), [Auth contract](AUTH.md).

## Contents

- [Server and URLs](#server-and-urls)
- [Accounts and security](#accounts-and-security)
- [Sharing and registration](#sharing-and-registration)
- [Limits and quotas](#limits-and-quotas)
- [Rate limits](#rate-limits)
- [Resource caps (both auth modes)](#resource-caps-both-auth-modes)
- [AI check (AI-text detector)](#ai-check-ai-text-detector)
- [Storage (S3 / MinIO)](#storage-s3--minio)
- [Logging](#logging)
- [Docker Compose only](#docker-compose-only)
- [Tailscale edition](#tailscale-edition)
- [Build-time arguments](#build-time-arguments)
- [Set inside the image](#set-inside-the-image)
- [Which settings apply in `AUTH_MODE=none`](#which-settings-apply-in-auth_modenone)

## Server and URLs

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | Port the server listens on **inside** the container. Compose sets it from `APP_INTERNAL_PORT` |
| `PUBLIC_URL` | _(empty)_ | Public base URL, e.g. `https://typst.example.com`. Used for share-link and invite URLs, the "Connect AI agent" snippets, signed export links and as an allowed origin. Empty = derived from the request. **Set it behind any proxy.** Trailing slashes are removed |
| `DATA_DIR` | `/data` (image) / `./data` (bare) | SQLite database, workspaces, package cache, ZIP spool (`<DATA_DIR>/tmp`) |
| `PACKAGE_CACHE_DIR` | `<DATA_DIR>/packages` | Cache of `@preview` package archives (see [air-gapped installs](OPERATIONS.md#air-gapped-installs)) |
| `WEB_DIST_DIR` | `/app/apps/web/dist` (image) | Built SPA served by the server. Unset = API only |
| `TYPST_BIN` / `TINYMIST_BIN` | `typst` / `tinymist` (image: `/usr/local/bin/...`) | Binaries used for export/compile and the language server |
| `FONT_DIR` | `/usr/share/fonts/typst-collab` (image) | Font pack directory; set empty to disable the pack. See [Fonts](../README.md#fonts) |

## Accounts and security

| Variable | Default | Description |
|---|---|---|
| `AUTH_MODE` | `accounts` | `accounts`: sign-in, roles, share links, quotas, MCP tokens. `none`: **no authentication at all**, behaves like the pre-auth version ([details](../README.md#auth_modenone-lan-and-legacy-installs)). Any other value stops the server |
| `ADMIN_USERNAME` | `admin` | **First start only** (no user exists yet): username of the first administrator. 2-32 characters: letters, digits, `.`, `_`, `-`, starting with a letter or digit |
| `ADMIN_PASSWORD` | _(empty)_ | **First start only.** Empty = the administrator is `admin`/`admin` and the instance is in *setup state* until the password is changed. If set, the account is created with it and no change is forced. Must satisfy the password policy (10-256 characters, not on the common-password list, not equal to the username), otherwise the server **does not start** (`fatal: Invalid ADMIN_PASSWORD: ...`, checked before the S3 bucket is touched). Changing either variable later has no effect |
| `REGISTRATION` | `closed` | *runtime.* `closed`: only admins create accounts; `invite`: accounts are created from invite links; `open`: anyone can register at `/register` (and invites work) |
| `ALLOWED_ORIGINS` | _(empty)_ | Comma-separated browser origins (`https://a.example.com,https://b.example.com`, scheme + host [+ port], no path) that may call the API with credentials and open websockets, **in addition to** the page's own origin and `PUBLIC_URL`. Mutating requests and websocket upgrades from any other `Origin` get `403 bad_origin` |
| `COOKIE_SECURE` | `auto` | Session cookie flavour. `auto`: `Secure` + `__Host-tc_session` when the request is HTTPS (via `X-Forwarded-Proto` from a trusted proxy, or because `PUBLIC_URL` is an `https://` URL for this host), otherwise plain `tc_session`. `true`: always Secure (login does not work over plain HTTP). `false`: never Secure |
| `TRUST_PROXY` | server: `0`; compose files: `1`; `docker-compose.override.yml`: `0` | Number of reverse proxies (0-10) in front of the app whose `X-Forwarded-For/-Host/-Proto` are trusted: the client address is the N-th entry from the **right** of `X-Forwarded-For`. `0` = use the socket address only. Controls login lockouts, per-IP caps, shown IP addresses and the scheme/host used for the Origin check. **Too high lets clients forge their address; too low makes every user share the proxy's address** (then one user's failed logins lock everybody). Ignored in `none` mode (the legacy behaviour trusts the first `X-Forwarded-For` hop and `X-Real-IP`) |
| `SHOW_IPS` | `everyone` | Who sees other people's IP addresses (presence, activity, sessions): `everyone`, `admins` or `none` (with `admins`/`none` no address is stored in project data at all) |
| `ALLOW_PRIVATE_FETCH` | `false` in `accounts`, `true` in `none` | Let the MCP `upload_asset` URL fetch reach private/LAN addresses (RFC 1918, Tailscale/CGNAT, ULA). Loopback, link-local/cloud-metadata and multicast are always blocked in `accounts` mode |

## Sharing and registration

| Variable | Default | Description |
|---|---|---|
| `ALLOW_GUEST_EDIT_LINKS` | `true` | *runtime* (`guestEditLinks`). Anonymous guests of a share link may get the editor role. Off: editor links need "Require an account", and existing editor guests are capped at commenting |
| `GUEST_EXPORT` | `true` | *runtime.* Guests may export (PDF/PNG/SVG/ZIP) |
| `USERS_CAN_INVITE` | `false` | *runtime.* Non-admin users may create invite links (needs `REGISTRATION` = `invite` or `open`) |
| `MAX_LINKS_PER_PROJECT` | `20` | Active share links per project (1-10000). Environment only |
| `MAX_TOKENS_PER_USER` | `20` | Active MCP API tokens per account (1-10000, **no unlimited**). Environment only |

## Limits and quotas

The nine values marked *runtime* can be changed under *Admin > Settings*; per-user storage and project-count overrides are set per account (*Admin > Users > Storage limits*). All are whole numbers `0`-`10,000,000`; `0` = unlimited. **Administrators are exempt**, and nothing here is enforced in `AUTH_MODE=none`. Charged to the **owner** of a project.

| Variable | Default | Description |
|---|---|---|
| `DEFAULT_USER_STORAGE_MB` | `1024` | *runtime.* Storage per account: unique asset blobs + text + versions of everything it owns. At 100 % uploads, ZIP imports, copies, new projects and manual versions are refused; text edits continue until 110 %, then anything that grows text is refused |
| `DEFAULT_USER_MAX_PROJECTS` | `0` | *runtime.* Projects one account may own |
| `MAX_PROJECT_MB` | `0` | *runtime.* Size of one project |
| `MAX_UPLOAD_MB` | `100` | *runtime.* One uploaded file (the effective ceiling is also bounded by the owner's remaining storage) |
| `MAX_FILES_PER_PROJECT` | `500` | *runtime.* Text files + assets per project (folders and `@preview` packages do not count). Bigger existing projects are grandfathered: they just cannot add files |
| `MAX_DOC_MB` | `64` | *runtime.* Text bytes of one live document |
| `MAX_COMPILES_PER_USER` | `2` | *runtime.* Concurrent compiles/exports/renders per account over REST **and** MCP (`429 too_many_compiles`) |
| `MAX_LSP_PER_USER` | `4` | *runtime.* Language-server connections (editor tabs) per account (websocket close `4429`) |
| `MAX_WS_PER_IP` | `40` | *runtime.* Websocket connections (editor + language server) per client address (`4429`). Needs a correct `TRUST_PROXY` |

## Rate limits

In-memory, per process, `accounts` mode only. `0` disables a limit. Environment only. Responses carry `X-RateLimit-Limit/-Remaining/-Reset`; over the limit: `429` with `Retry-After`.

| Variable | Default | Description |
|---|---|---|
| `RATE_LIMIT_API_PER_MIN` | `600` | `/api` requests per minute per account / guest session / address |
| `RATE_LIMIT_HEAVY_PER_MIN` | `30` | Compile, export, `check` and page-render requests per minute (stricter bucket) |
| `RATE_LIMIT_MCP_PER_MIN` | `300` | `/mcp` requests per minute per API token |

**Public endpoints and sign-in (per client address; `0` disables the three rate limits, never the sign-in lock).** Environment only.

| Variable | Default | Description |
|---|---|---|
| `LOGIN_MAX_PER_USER` | `10` | Failed sign-ins per address + username (1-100000) before a progressive lock: 1 minute, doubled by each further failure, **capped at 15 minutes**. A success clears it. Unknown usernames are counted and answered exactly like known ones (no enumeration). The counter is per address, so a remote attacker cannot lock the real owner out from another address |
| `LOGIN_MAX_PER_IP` | `60` | Failed sign-ins per address over all usernames (1-100000) before the same progressive lock, capped at 1 hour. Everyone behind one NAT shares it: raise it for a large office / school (see [Operations](OPERATIONS.md#sign-in-locks-and-shared-addresses)) |
| `RATE_LIMIT_SHARE_RESOLVE_PER_MIN` | `30` | Share-link resolve and join requests per minute per address |
| `RATE_LIMIT_INVITE_INFO_PER_MIN` | `30` | Invite-link lookups per minute per address |
| `RATE_LIMIT_REGISTER_PER_HOUR` | `10` | Registrations (invite or open registration) per hour per address |
| `RATE_LIMIT_LOOKUP_PER_MIN` | `60` | User look-ups (the share dialog's name search) per minute per account |

Fixed (not configurable): the password-change attempt lock follows `LOGIN_MAX_PER_USER`; WebSocket handshakes and `/api/health` are not rate limited here (`MAX_WS_PER_IP` caps connections).

## Resource caps (both auth modes)

These protect the host and apply with `AUTH_MODE=none` too. Environment only.

| Variable | Default | Range | Description |
|---|---|---|---|
| `MAX_ZIP_MB` | `256` | 1-4096 | Largest ZIP accepted for import (compressed size; real decompressed bytes, entry count, nesting and expansion ratio are limited separately). The upload is spooled to `<DATA_DIR>/tmp`, not held in memory. **`0` is not allowed** |
| `LSP_MAX_SESSIONS` | `40` | 0-10000 | Language servers (one `tinymist` process each, roughly 65-95 MB) running at once across all users. Over it the websocket closes with `1013` and the editor retries. `0` = unlimited |
| `COMPILE_QUEUE_MAX` | `64` | 0-100000 | Compiles/exports/renders allowed to **wait** for a free compiler slot; the next gets `503 busy` + `Retry-After`. `0` = unbounded |
| `COMPILE_QUEUE_TIMEOUT_S` | `45` | 0-3600 | Longest a compile may wait for a slot before `503 busy`. `0` = no timeout |
| `MAX_COMPILE_MEM_MB` | `1024` | 0-1000000 | Resident memory of one `typst` child; above it the process group is killed (checked every 250 ms) and the compile fails with "Compilation exceeded the memory limit". `0` = unlimited. Counted in the `limit_hits` audit entries as `memory_limit` |
| `MAX_LSP_MEM_MB` | `1536` | 0-1000000 | The same for one `tinymist` child: the editor's language-server socket closes with `1011` "Language server exceeded the memory limit" (it reconnects). `0` = unlimited |
| `WS_MAX_BUFFERED_MB` | `8` | 0-1024 | Unsent bytes tolerated per websocket peer (plus its biggest message); a peer that stops reading is closed with `4408 slow_consumer` and reconnects. `0` = no cap |

## AI check (AI-text detector)

The editor's **AI check** button sends the prose of the open file (or the selection) to [ZeroGPT](https://www.zerogpt.com) and shows the detector's verdict. **It is on by default**, so by default the document text of whoever presses the button **leaves this server** (the browser asks for consent once per browser). Only people who can edit the project (owner, project admin, editor) see and can use it; the server enforces that (`POST /api/projects/:id/ai-check`, role `project:edit`). Nothing is stored or cached here and the text is never logged (the audit log records project, user, provider and character count). Both auth modes. Environment only.

| Variable | Default | Description |
|---|---|---|
| `AI_DETECT` | `on` | `off` (also `false`, `0`, `no`) switches the feature off completely: no button, the endpoint answers `404 ai_detect_disabled`. Anything other than `on`/`off` stops the server |
| `ZEROGPT_API_KEY` | _(empty)_ | Key from ZeroGPT's business API. With it the **official, supported** API is used (`ApiKey` header). Never logged, never sent to the browser |
| `AI_DETECT_PER_MIN` | `6` | Checks per user (account, guest session or address) per minute (`429 rate_limited_ai` + `Retry-After`); `0` = unlimited |
| `AI_DETECT_PER_HOUR` | `60` | The same per hour; `0` = unlimited |
| `AI_DETECT_MAX_CONCURRENT` | `3` | Checks in flight at once, server-wide; above it `503 busy` + `Retry-After: 5`; `0` = unlimited |

**Keyless mode (the default, unofficial).** Without `ZEROGPT_API_KEY` the server calls `https://api.zerogpt.com/api/detect/detectText` exactly the way ZeroGPT's own web page does (browser-like `Origin`, `Referer` and `User-Agent`, no key). That is not a supported API: ZeroGPT may rate limit or block it at any time (users then see "The detector is rate limiting; try again in a minute" or "not available right now"), and using it may be against their terms. The start-up log says which mode is active. For a deployment you depend on, set `ZEROGPT_API_KEY` (or `AI_DETECT=off`).

Limits: 15,000 characters and 40 words per check (the server refuses more, or fewer, with a clear message and never truncates; the web app offers to check the first 15,000 characters), 64 KB request body, 20 s timeout, answers over 1 MB or in an unexpected shape are rejected, redirects are never followed. The result is advisory: AI detectors are unreliable.

## Storage (S3 / MinIO)

| Variable | Default | Description |
|---|---|---|
| `S3_ENDPOINT` | `http://minio:9000` (compose) | S3 endpoint the app talks to |
| `S3_REGION` | `us-east-1` | Region |
| `S3_BUCKET` | `typst-collab` | Bucket (created privately by `minio-init`; with an external S3 create it yourself) |
| `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` | `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD` | Credentials |
| `S3_FORCE_PATH_STYLE` | `true` | Path-style addressing (required for MinIO) |

Using an external S3 (AWS S3, Cloudflare R2, Garage, SeaweedFS, ...): set all `S3_*` variables, create the bucket yourself and start only the app: `docker compose up -d --build --no-deps app`.

## Logging

| Variable | Default | Description |
|---|---|---|
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error`. Output is one JSON object per line on stdout/stderr (`docker compose logs -f app`). Every HTTP request except `/api/health` is logged at `info` (tokens in share and invite paths are replaced by `:token`) |
| `LOG_SILENT` | _(empty)_ | Any non-empty value turns logging off (used by the test suites) |

## Docker Compose only

Read by the compose files, not by the server.

| Variable | Default | Description |
|---|---|---|
| `APP_PORT` | `3000` | Host port for the web UI / API / MCP, published by `docker-compose.override.yml` (plain `docker compose up`) |
| `APP_INTERNAL_PORT` | `3000` | Port inside the container (becomes `PORT`); what Coolify and other proxies route to. Not supported by the Tailscale file (fixed at 3000) |
| `APP_MEM_LIMIT` | `2g` | Memory limit of the app container (typst and tinymist processes are spawned per compile / editor tab) |
| `MINIO_ROOT_USER` | `typstcollab` | MinIO root user (also the app's S3 key by default). **Change it** |
| `MINIO_ROOT_PASSWORD` | `change-me-minio-secret` | MinIO root password (min. 8 characters). **Change it before the first start** |
| `MINIO_CONSOLE_PORT` | `9001` | Host port of the MinIO console (override file) |
| `MINIO_API_PORT` | `9000` | Host port of the S3 API; only used if you uncomment the mapping in `docker-compose.override.yml` (the dev stack publishes it) |
| `MINIO_MEM_LIMIT` | `1g` | Memory limit of the MinIO container |
| `MINIO_IMAGE` / `MC_IMAGE` | `docker.io/bitnamilegacy/minio:2025.7.23-debian-12-r5` | S3 server image, and the image providing `mc` for bucket creation (see [MinIO image](../README.md#minio-image)) |

## Tailscale edition

For [`docker-compose.tailscale.yml`](../docker-compose.tailscale.yml) only.

| Variable | Default | Description |
|---|---|---|
| `TS_AUTHKEY` | _(required)_ | Auth key from <https://login.tailscale.com/admin/settings/keys>; only needed on the first start (state is kept in the `tailscale-state` volume) |
| `TS_HOSTNAME` | `typst-collab` | Node name: `https://<TS_HOSTNAME>.<tailnet>.ts.net` |
| `TS_EXTRA_ARGS` | _(empty)_ | Extra `tailscale up` flags, e.g. `--advertise-tags=tag:typst-collab` |
| `TS_SERVE_PROTO` | `https` | `https` (needs HTTPS certificates in the tailnet) or `http` (port 80). With `http`, leave `COOKIE_SECURE` on `auto` (never `true`) |
| `TAILSCALE_IMAGE` | `tailscale/tailscale:stable` | Sidecar image |

## Build-time arguments

Passed to `docker compose build` (they are `build.args`, not runtime variables).

| Variable | Default | Description |
|---|---|---|
| `TYPST_VERSION` / `TINYMIST_VERSION` | `0.14.2` / `0.14.20` | Toolchain baked into the image; defaults live in [`scripts/versions.env`](../scripts/versions.env). Must match the Typst version of the browser compiler, see [Typst version pinning](../README.md#typst-version-pinning) |
| `FONT_PACK` | `basic` | `basic` or `full`, see [Fonts](../README.md#fonts) |
| `EXTRA_FONT_PACKAGES` | _(empty)_ | Extra apt font packages installed as system fonts, e.g. `fonts-noto-cjk-extra` |

## Set inside the image

Rarely changed: `NODE_ENV=production`, `PORT=3000`, `DATA_DIR=/data`, `PACKAGE_CACHE_DIR=/data/packages`, `WEB_DIST_DIR=/app/apps/web/dist`, `TYPST_BIN`, `TINYMIST_BIN`, `FONT_DIR`, `XDG_CACHE_HOME=/data/cache`, `XDG_DATA_HOME=/data/share`. The image runs as the non-root user `bun` under `tini`, with a health check on `/api/health`, and brotli sidecars (`*.br`) for the web build are generated at image build time.

Outbound HTTPS proxies: the server and the `typst`/`tinymist` child processes inherit the container's environment, so add `HTTPS_PROXY` / `NO_PROXY` under `app.environment` in your compose file if the container needs a proxy to reach `packages.typst.org` (not passed through by default).

## Which settings apply in `AUTH_MODE=none`

| Applies | Does not apply (ignored) |
|---|---|
| `PORT`, `DATA_DIR`, `PUBLIC_URL`, `S3_*`, `LOG_*`, `AI_DETECT*`, `ZEROGPT_API_KEY`, `MAX_ZIP_MB`, `LSP_MAX_SESSIONS`, `COMPILE_QUEUE_*`, `WS_MAX_BUFFERED_MB`, `ALLOW_PRIVATE_FETCH` (default `true`), `SHOW_IPS=none` (hides addresses in presence; `admins` is meaningless without admins) | `ADMIN_*`, `REGISTRATION`, `ALLOWED_ORIGINS` (CORS is open), `COOKIE_SECURE`, `TRUST_PROXY`, all per-user/per-project limits, rate limits, `MAX_LINKS_PER_PROJECT`, `MAX_TOKENS_PER_USER`, guest/invite settings |

Only the old sanity caps remain in `none` mode: 100 MiB per uploaded asset and 2 MiB per text file.
