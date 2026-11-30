# Operations guide

Running, securing, backing up, upgrading and troubleshooting a typst-collab instance. Back to the [README](../README.md) · see also [Configuration](CONFIGURATION.md), [MCP](MCP.md), [Auth contract](AUTH.md).

## Contents

- [What you see at start-up](#what-you-see-at-start-up)
- [Administration](#administration)
- [Reverse proxy and TLS](#reverse-proxy-and-tls)
- [Security notes](#security-notes)
- [Backup and restore](#backup-and-restore)
- [Upgrading](#upgrading)
- [Air-gapped installs](#air-gapped-installs)
- [Troubleshooting](#troubleshooting)
- [Performance](#performance)

## What you see at start-up

`docker compose logs app` prints one JSON object per line. The lines that matter, in order:

| Line (`msg`) | Meaning |
|---|---|
| `AUTH_MODE=none: no authentication; anyone who can reach this server can read and edit every project.` (warning, so `LOG_LEVEL=warn` still shows it) | Only in `none` mode |
| `created the administrator account "admin" with the default password "admin"; it must be changed at first sign-in ...` (warning) | First start in `accounts` mode: the instance is in **setup state** until that password is changed |
| `created the administrator account "<name>" from ADMIN_USERNAME/ADMIN_PASSWORD` | First start with `ADMIN_PASSWORD` set: no forced change |
| `assigned N ownerless project(s) to "admin"` | First start in `accounts` mode on data from a pre-auth or `none` install: every existing project now belongs to the first administrator |
| `setup pending: the administrator "admin" still has the default password ...` (warning) | Repeated at **every** start while the setup state lasts |
| `typst-collab listening` (`port`, `dataDir`, `s3`, `authMode`, `trustProxy`, `cookieSecure`, `setupRequired`) | Ready, with the settings that matter for security in one line |
| `static assets: serving prebuilt brotli (.br) files from the web build` | The image ships `.br` files next to the web build; nothing is compressed at run time |
| `fonts: font pack loaded` | The font pack was found (`faces` count) |

An invalid configuration value stops the process with **one line on stderr**, `fatal: Invalid <NAME>: ...`, exit code 1 (no stack trace; set `LOG_LEVEL=debug` to see one), before anything is opened; with `restart: unless-stopped` Docker keeps retrying and the same line repeats in the log. An `ADMIN_PASSWORD` that is too short or too common is rejected the same way (`fatal: Invalid ADMIN_PASSWORD: ...`) **before** the S3 bucket is touched, but only while no account exists yet (it is ignored afterwards).

**Admin CLI.** `docker compose exec app typst-collab-admin <command>` (the image's wrapper for `bun /app/apps/server/src/cli/admin.ts`) prints only its result or a one-line error and exits 0 / 1 (2 for a usage error). From a source checkout use `bun run --silent admin <command>` (plain `bun run admin` also prints Bun's `$ bun ...` and `error: script ... exited` lines).

## Administration

Administrators see an **Admin** entry in the account menu (`/admin`). Everything below also works over the API (see the appendix of [AUTH.md](AUTH.md)).

| Area | What you can do |
|---|---|
| **Users** | Create accounts (optionally with a password; otherwise a one-time temporary password is shown once and must be changed at first sign-in), make a user an admin or a regular user, disable/enable (ends their sessions and open connections at once), reset a password, view and end sessions, delete (their projects must be transferred to another account first), see storage per user and set per-user overrides (**Storage limits**: instance default, unlimited or custom for storage and project count) |
| **Invites** | Create invite links (`/invite/<token>`) with expiry, optional project and role, a note; see who used them. Only possible while registration is not `closed` |
| **Projects** | Every project with owner, size, files, members, active share links and last activity; search and sort; open; storage details (assets / text / versions); **transfer ownership** (and choose what the previous owner keeps); delete |
| **Settings** | Registration (`closed`, `invite`, `open`), users can invite, editor links without an account, guests can export, and the nine limits (storage, projects, project size, upload, files, document size, compiles, language servers, websocket connections). Each setting shows whether it is the environment default or a custom value |
| **Audit** | Sign-ins and failures, password changes, user/role/quota changes, share and invite events, token events, ownership transfers, settings, export links, version deletions and aggregated limit hits; filter by kind and person and by time; kept 90 days |

Things that need the CLI or API:

- **Command-line tool** (works on the same database, also while the server runs). From the compose directory:

  ```bash
  docker compose exec app typst-collab-admin list-users
  docker compose exec app typst-collab-admin create-user alice                 # prints a one-time temporary password
  docker compose exec app typst-collab-admin create-user bob --admin --password 'a long passphrase' --name "Bob B."
  docker compose exec app typst-collab-admin reset-password alice              # prints a one-time temporary password, signs alice out, clears her lockout
  ```

  (The `$ bun run ...` echo lines and, on failure, `error: script "admin" exited with code 1` are Bun's own and harmless.) Coolify: use the service's terminal, same commands.
- **Lockout recovery without e-mail.** Nobody can reset their own password (there is no SMTP). If the only administrator forgot the password, run `reset-password <admin>`; this also lifts the setup state. Another administrator can do the same under *Users > Reset password*.
- **Moving a pre-existing project to a person's own account:** *Admin > Projects > Transfer*. Versions, comments and authorship stay. The previous owner may keep admin (manager), editor, commenter or viewer access.
- **Revoking a token of another user:** `DELETE /api/admin/tokens/:id` (list with `GET /api/admin/tokens?user=<name>`); there is no screen for it yet.
- **Recounting storage:** *Admin > Users > Recount* (or `POST /api/admin/usage/recompute`). Usage is also recomputed at start-up and hourly.

## Reverse proxy and TLS

typst-collab does not terminate TLS itself. For anything beyond a trusted LAN put it behind a proxy that does (Caddy, Traefik, nginx, Coolify, Cloudflare, `tailscale serve`) and set:

| Setting | Value | Why |
|---|---|---|
| `PUBLIC_URL` | `https://typst.example.com` | Share/invite links, MCP snippets, signed export links; also an allowed origin |
| `TRUST_PROXY` | number of proxies in front (`1` for one) | Real client address for login lockouts, `MAX_WS_PER_IP` and the shown IPs; scheme/host for the Origin check. The compose files default to `1`; with the published-port override (plain `docker compose up`) it is `0` |
| `COOKIE_SECURE` | `true` | Session cookie is always `Secure` with the `__Host-` prefix, independent of which headers the proxy sends |
| `ALLOWED_ORIGINS` | only if the app is also used from another origin | Normally empty |

The proxy must: pass **websocket upgrades** on `/ws/*`, pass `/mcp` without buffering, send `X-Forwarded-For` (and ideally `X-Forwarded-Proto`/`-Host`), and not buffer the activity stream (`/api/projects/:id/activity/stream`, an SSE endpoint with a heartbeat every 20 s).

Caddy (websockets and streaming work without extra configuration):

```
typst.example.com {
    reverse_proxy app:3000
}
```

nginx (reference, adapt to your setup):

```nginx
location / {
    proxy_pass http://app:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;   # map $http_upgrade $connection_upgrade { default upgrade; '' close; }
    proxy_buffering off;
    proxy_read_timeout 3600s;
    client_max_body_size 300m;                          # at least MAX_UPLOAD_MB / MAX_ZIP_MB
}
```

How the server decides (verified against a running instance):

- With `TRUST_PROXY=0` the scheme and host come from the socket, so a TLS-terminating proxy makes the browser's `Origin: https://...` look foreign: every login and edit is refused with `403 bad_origin`. Set `TRUST_PROXY=1` (and/or `PUBLIC_URL`).
- With `TRUST_PROXY=1` the request's `X-Forwarded-Host` (or `Host`) is compared with the browser's `Origin` host. If your proxy rewrites `Host` to the container name and sends no `X-Forwarded-Host`, set `PUBLIC_URL` so the origin is known.
- The cookie is `Secure` + `__Host-tc_session` when the request is HTTPS as far as `X-Forwarded-Proto` (trusted) or a matching `PUBLIC_URL` tells. If neither is visible the server issues a plain `tc_session` cookie: it works but is not `Secure`. `COOKIE_SECURE=true` removes the guesswork for HTTPS deployments. Never combine it with plain-HTTP access: browsers drop `Secure` cookies on `http://` (except `localhost`), so login appears to succeed and the next request is signed out.

## Security notes

**What protects what**

- **Transport.** No TLS in the app: use your proxy / Tailscale for HTTPS and keep the app and MinIO ports off the public internet (the base compose file publishes nothing; the override publishes only the app and the MinIO console on the host: bind them to an internal address if needed).
- **Passwords:** argon2id (`Bun.password`), minimum 10 characters, a common-password list, lockouts. **Sessions** are random server-side tokens (cookie `HttpOnly`, `SameSite=Lax`, 30 days sliding, at most 10 per account). **Share links, invites and API tokens** are 32 random bytes, shown once, stored only as SHA-256 hashes.
- **CSRF / cross-origin:** mutating requests and websocket upgrades must come from the page's own origin, `PUBLIC_URL` or `ALLOWED_ORIGINS` (`Origin` check); CORS is same-origin. Strict `Content-Security-Policy`, `X-Frame-Options: DENY`, uploaded SVG/HTML are sandboxed.
- **Authorization:** every route, websocket and MCP tool goes through one policy table; a project you have no role on answers `404`. Project roles: owner > manager ("Admin" in the People list) > editor > commenter > viewer; managers share and configure the project but cannot delete it, transfer it, see its storage, or hand out `manager` through share links (see the permissions matrix in the [README](../README.md#accounts-roles-and-sharing)).
- **Tailscale identity headers are not used for authentication.** Being on the tailnet gets a device to the sign-in page; the app still requires an account.

**What is *not* encrypted or protected**

- There is **no end-to-end encryption**: the server must read documents to compile them, run the language server, serve MCP and keep history. Anyone with access to the host, the volumes or the MinIO bucket can read every project. Use encrypted disks/volumes or S3 server-side encryption if that matters.
- The bundled MinIO is private to the compose network, unencrypted, and uses a frozen image without security updates.
- Editors are trusted collaborators: authorship attribution inside a document can be forged by an editor.
- IP addresses are shown to everyone by default (`SHOW_IPS`).

**Backups contain secrets.** The SQLite database holds password hashes, the hashes of sessions, share links, invites and tokens, the audit log (with IP addresses) and the HMAC key for signed export links (`export_link_secret`, stored unhashed). Treat backups like the live system: encrypt them, restrict access. Restoring an old backup also restores old state: users, links and tokens revoked since then become active again, and passwords changed since then revert.

**Rotating things**

| What | How |
|---|---|
| A person's password | *Admin > Users > Reset password* or `docker compose exec app typst-collab-admin reset-password <user>` |
| One person's sessions | *Admin > Users > Sessions…* (or the person: *Account > Sessions > Sign out everywhere*) |
| All sessions (e.g. after a suspected leak) | `docker compose exec app bun -e 'import {Database} from "bun:sqlite"; new Database("/data/typst-collab.db").run("DELETE FROM sessions")'` (everyone, guests included, must sign in again) |
| An agent token | *Account > Agent tokens > Revoke* (admins: `DELETE /api/admin/tokens/:id`) |
| A share link or invite | Revoke it in the Share dialog / *Admin > Invites* |
| Signed export links (valid 10 minutes) | `docker compose exec app bun -e 'import {Database} from "bun:sqlite"; new Database("/data/typst-collab.db").run("DELETE FROM settings WHERE key = ?", ["export_link_secret"])'` (a new key is generated on next use; every outstanding link stops working) |
| MinIO / S3 credentials | Change `MINIO_ROOT_USER/PASSWORD` and `S3_*` together; see the first entries of [Troubleshooting](#troubleshooting) about credentials stored in the MinIO volume |
| The first administrator's default password | Sign in once and choose a new one; `ADMIN_PASSWORD` only matters on the very first start |

### Sign-in locks and shared addresses

Failed sign-ins are counted **per client address + username** (`LOGIN_MAX_PER_USER`, 10) and **per client address** over all usernames (`LOGIN_MAX_PER_IP`, 60); the persisted lock is progressive: 1 minute, then doubled by every further failure after it expires, **capped at 15 minutes** per address + username and 1 hour per address; a successful sign-in clears the counter. Because the counters include the address, a remote attacker cannot lock the real owner out of their own account from another address, and unknown usernames are counted and answered exactly like known ones, so the response never tells whether an account exists. The price is the **shared address**: everybody behind one NAT or proxy (an office, a school, a Tailscale node, or a misconfigured `TRUST_PROXY` that makes every request look like the proxy) shares the 60-failure budget, so one person guessing wrongly can lock the others for up to an hour. For such networks raise `LOGIN_MAX_PER_IP` (and the public endpoints' `RATE_LIMIT_*` variables) and make sure `TRUST_PROXY` is the exact number of proxies in front of the app. The locks are in the database (they survive restarts); `typst-collab-admin reset-password <user>` also clears the user's locks. Details: [Configuration](CONFIGURATION.md#rate-limits).

## Backup and restore

All state is in two named volumes (`<project>_app-data`, `<project>_minio-data`): SQLite (accounts, projects, Yjs history, versions, audit log) and workspaces/package cache in `app-data`, and the asset blobs in `minio-data`. **Back up both consistently**: stop the app first, or accept that a live backup may be slightly inconsistent.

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

Individual projects can also be exported from the UI as ZIP (files and assets, no accounts, history or comments) and re-imported on the home page. Remember the [security note](#security-notes): the database backup contains hashed passwords and tokens.

## Upgrading

```bash
git pull
docker compose up -d --build        # rebuilds the image, keeps volumes
```

Data lives in volumes and survives rebuilds; **take a [backup](#backup-and-restore) before upgrading across versions**. Database migrations run automatically at start-up and are append-only. Changing `TYPST_VERSION` / `TINYMIST_VERSION` only needs a rebuild of the `app` image.

### From the pre-auth version (no accounts)

1. **Back up** `app-data` and `minio-data` first.
2. Pull and rebuild as above. The new version migrates the database in place (a test upgrades a database from before accounts, with projects, and checks that they end up with the administrator).
3. Choose how it should behave:
   - **Keep the old behaviour:** set `AUTH_MODE=none` in `.env` before starting. Nothing else changes: no login, no quotas, open MCP, random per-browser identities.
   - **Use accounts (the default):** just start it. The first start creates the administrator (`admin`/`admin`, or `ADMIN_USERNAME`/`ADMIN_PASSWORD`) and logs `assigned N ownerless project(s) to "admin"`: **all existing projects now belong to that administrator**. Sign in, choose a new password, create accounts (or invites), then move projects to their people with *Admin > Projects > Transfer*, or share them with members and links.
4. After switching to accounts, things that stop working until updated: browsers must sign in (the old per-browser identity is replaced by the account); **MCP agents need a token** (they get `401`: create tokens, see [MCP](MCP.md)); bookmarked project links need sign-in and access; the compose `TRUST_PROXY` now matters (see [Reverse proxy and TLS](#reverse-proxy-and-tls)).
5. Switching back to `AUTH_MODE=none` is safe: users, shares and tokens are hidden, not deleted, and projects keep their owner. Switching to `accounts` again later brings them back.

**Downgrading** to a version without accounts is not supported in place: restore the backup you took before upgrading (the schema has moved on; older code has not been tested against it). If you only want the old *behaviour*, use `AUTH_MODE=none` on the new version.

## Air-gapped installs

The server (and `typst` / `tinymist`) fetch `@preview` packages from `https://packages.typst.org` on first use. Without outbound access, pre-seed the caches on a connected machine and copy them into the `app-data` volume:

- browser-facing proxy cache `PACKAGE_CACHE_DIR` (`/data/packages`): files named `<name>-<version>.tar.gz` fetched from `https://packages.typst.org/preview/` plus `index.json`;
- server-side `typst` / `tinymist` cache `<PACKAGE_CACHE_DIR>/typst` (`/data/packages/typst`): the layout of `typst`'s own cache (`preview/<name>/<version>/...`; run `typst compile` on a connected machine and copy `~/.cache/typst/packages/`).

```bash
docker run --rm -v typst-collab_app-data:/data -v "$PWD/seed":/seed alpine sh -c \
  'mkdir -p /data/packages/typst && cp -r /seed/packages/. /data/packages/ && cp -r /seed/typst-packages/. /data/packages/typst/ && chown -R 1000:1000 /data'
```

Citation lookup (`/api/cite/lookup`) needs outbound HTTPS to `api.crossref.org`, `export.arxiv.org` and `openlibrary.org`; without it the endpoint answers 502/504.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| **Everything answers `403 setup_required`**; the app shows a "Choose a new password" screen | The instance is still on the default `admin`/`admin` password. Sign in as the administrator and choose a new password. Locked out of that? `docker compose exec app typst-collab-admin reset-password admin` (this also ends the setup state). To avoid it, set `ADMIN_PASSWORD` before the first start |
| **Locked out** (`429 too_many_attempts`, "Try again in N seconds") | 10 wrong passwords for one address+username within 15 minutes lock that pair for a minute, doubling with every further failure (max 24 h). Wait, or reset the password with the CLI (it clears the lockout). Behind a proxy with `TRUST_PROXY=0` all users share the proxy's address and lock each other out: set `TRUST_PROXY` |
| **Lost the admin password / no administrator can sign in** | `docker compose exec app typst-collab-admin reset-password <username>` prints a one-time temporary password (list users with `list-users`) |
| **Login seems to work, then you are signed out again** (cookie not set) | The session cookie is `Secure` (`COOKIE_SECURE=true`, or the proxy reports HTTPS) but the browser uses plain `http://`: browsers discard `Secure` cookies over HTTP. Use HTTPS, or `COOKIE_SECURE=false`/`auto` for plain-HTTP access. The reverse also happens: a missing `X-Forwarded-Proto` gives a non-`Secure` cookie over HTTPS: set `PUBLIC_URL` and `COOKIE_SECURE=true` |
| **`403 bad_origin` ("Cross-origin request refused") on login or edits** behind a proxy | The browser's `Origin` is not the origin the server believes it is. Set `PUBLIC_URL` to the exact URL users type, set `TRUST_PROXY` to the number of proxies (`1`), and make the proxy pass `Host`/`X-Forwarded-Host`. Extra origins: `ALLOWED_ORIGINS`. Websockets fail the same way (HTTP 403 on the upgrade) |
| **`403 origin_required`** from a script using a session cookie | Requests carrying a cookie need an `Origin` (or `Sec-Fetch-Site`) header. Scripts should use a header `Origin: <your URL>` or, for agents, an MCP token |
| **`429 rate_limited`**, "Slow down" toast | `RATE_LIMIT_API_PER_MIN` (600 per account/address), `RATE_LIMIT_HEAVY_PER_MIN` (30 compile/export per minute) or `RATE_LIMIT_MCP_PER_MIN` was exceeded. The web app waits and retries reads by itself; scripts should honour `Retry-After`. Raise the variable if legitimate use needs it (`0` disables) |
| **`429 too_many_compiles` / "Too many editor sessions: close a tab"** | Per-user caps `MAX_COMPILES_PER_USER` / `MAX_LSP_PER_USER` / `MAX_WS_PER_IP`. Close tabs, or raise them under *Admin > Settings* |
| **`503 busy`** on export or preview | The server-wide compile queue is full (`COMPILE_QUEUE_MAX`) or the wait exceeded `COMPILE_QUEUE_TIMEOUT_S`; retry after the `Retry-After` seconds. Language-server tabs showing "try again later" mean `LSP_MAX_SESSIONS` is reached |
| **"Storage full" / `quota_exceeded`** | The project owner has used 100 % of their storage (`DEFAULT_USER_STORAGE_MB` or the per-user override): uploads, imports, copies and new projects are refused, text edits continue until 110 %. Free space (delete big assets, **delete old versions**: Storage dialog, or prune), or raise the limit under *Admin > Users > Storage limits*. At 110 % text that grows the project is removed again by the server: the web app offers "Copy what I typed" |
| **`file_limit`** ("This project has reached the 500 file limit") | `MAX_FILES_PER_PROJECT`. Large asset sets (many images): ZIP them or raise the limit under *Admin > Settings* |
| **Invite or share link says "closed" / "gone"** | Registration is `closed` (invites cannot be created or used), or the link was revoked, expired or used up |
| **Share links and invite URLs show `http://app:3000/...` or the wrong host** | `PUBLIC_URL` is not set; set it |
| **`app` crash-loops right after a config change** | Invalid value; `docker compose logs app` shows `Invalid <NAME>: ...` (see [start-up](#what-you-see-at-start-up)) |
| **Port already in use** | Set `APP_PORT` / `MINIO_CONSOLE_PORT` in `.env`, then `docker compose up -d` |
| **`app` stays in "waiting" / MinIO errors** | `docker compose logs minio minio-init`. If you changed `MINIO_ROOT_USER/PASSWORD` *after* the first start, the old credentials are stored in the `minio-data` volume: change them back, or delete the volume (`docker compose down -v`, **destroys data**), or change the credentials with `mc admin user` |
| **`access denied` / signature errors from the app** | `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` must match the MinIO root credentials (they default to them). `S3_FORCE_PATH_STYLE=true` for MinIO |
| **Preview and exported PDF differ / "unknown function"** | Browser and server run different Typst versions: check `TYPST_VERSION` ([pinning](../README.md#typst-version-pinning)) |
| **`unknown font family: ...`** | The family is not in the [font pack](../README.md#fonts) (`GET /api/fonts/default`) nor in the project's `fonts/` folder. Upload the files into `fonts/`; Traditional Chinese / Japanese / Korean need the `full` pack (`FONT_PACK=full docker compose build app`) |
| **`@preview` packages fail to download** | The container needs outbound HTTPS to `packages.typst.org` (add `HTTPS_PROXY` under `app.environment` if it needs a proxy), or see [Air-gapped installs](#air-gapped-installs) |
| **Behind nginx the activity feed or "who is here" hangs** | Streaming responses are buffered: `proxy_buffering off` and `proxy_read_timeout` above 20 s |

Logs: `docker compose logs -f app` (set `LOG_LEVEL=debug` for more). Every request except `/api/health` is logged with status, duration and client address; tokens in share/invite paths are masked.

## Performance

- **Static files** (the 28 MB Typst WebAssembly and the app bundle) are served with brotli sidecars (`*.br`) generated during the image build, with `ETag`/`304`, `Range` and streaming: a cold start no longer spends minutes compressing, and memory stays flat under many parallel downloads. If you put a **CDN or caching proxy** in front, cache `/assets/*` (hashed, immutable for a year) and `/typst-fonts/*`; **never cache** `/api/*`, `/mcp`, `/s/*`, `/invite/*` or the websockets (`/ws/*`), and count the CDN as a hop in `TRUST_PROXY`.
- **Compile and language-server load** is what limits a single host: every editor tab runs one `tinymist` process (roughly 65-95 MB), every PDF/PNG export runs `typst`. `LSP_MAX_SESSIONS` (40) caps language servers across all users, `COMPILE_QUEUE_MAX` / `COMPILE_QUEUE_TIMEOUT_S` bound the waiting line (overflow answers `503 busy` immediately instead of piling up), `MAX_COMPILES_PER_USER` / `MAX_LSP_PER_USER` keep one person from taking all slots, and `APP_MEM_LIMIT` (2 GB) bounds the container. For more concurrent editors raise `APP_MEM_LIMIT` first, then `LSP_MAX_SESSIONS`.
- **Slow or stalled connections:** a websocket peer that stops reading is dropped after `WS_MAX_BUFFERED_MB` (8) of unsent data and reconnects by itself. Large ZIP imports are spooled to disk (`<DATA_DIR>/tmp`), not held in memory.
- **Single process:** rate limits, lockout counters and connection caps are per process; do not run several app replicas against the same database and volume.
- Load-test scripts that reproduce these measurements live in [`scripts/loadtest/`](../scripts/loadtest) (see the README).
