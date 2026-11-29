# typst-collab — Architecture & Contract

A self-hosted, project-based, real-time collaborative Typst editor. **No accounts and no authentication anywhere** — it is deployed on an internal network. Every browser session gets a random identity (name + avatar icon + color), shown in presence along with the client's IP address.

## Decisions (made with the user)

| Area | Decision |
|---|---|
| Editor | CodeMirror 6 + **tinymist** LSP (server-side, over WebSocket): completion, diagnostics, hover, signature help, symbols/outline, go-to-def, rename, formatting (typstyle built into tinymist) |
| Rendering | **In-browser WASM** (`@myriaddreamin/typst.ts`), incremental, vector live preview. Server also has the `typst` CLI for PDF export, PNG renders and MCP compile |
| Collaboration | **Yjs CRDT**, one Y.Doc per project, y-websocket wire protocol, cursors + selections + presence |
| Access | Open project list, anyone can open/edit anything. No auth, no tokens, no passwords. |
| Backend | TypeScript on **Bun** + **Hono**; **SQLite** (`bun:sqlite`) for metadata/Yjs updates/versions |
| Assets | **MinIO** (S3) in docker compose; Bun's built-in `S3Client` |
| MCP | Streamable-HTTP MCP server at `/mcp`: files & project CRUD, compile & diagnostics (+PNG page renders) |
| Extras | Version history & restore, `@preview` packages (server-side proxy+cache), ZIP import/export + templates, custom fonts |

## Repo layout

```
docker-compose.yml  Dockerfile  .env.example  README.md
docs/ARCHITECTURE.md                 (this file)
packages/shared/                     types, path rules, Yjs doc layout, identity generator   (@typst-collab/shared)
apps/server/src/
  index.ts                           composition root: builds AppContext, mounts everything, Bun.serve
  context.ts                         THE CONTRACT between server modules (interfaces)
  core/**                            config, sqlite, s3, Yjs doc manager + ws, ProjectStore impl, REST, versions, templates, zip, packages proxy, static SPA
  compile/**                         CompileService impl (typst CLI) + REST compile/export routes
  mcp/**                             MCP server (/mcp)
  lsp/**                             tinymist <-> WebSocket bridge (/ws/lsp/:projectId)
apps/web/                            React + Vite SPA (builds to apps/web/dist, served by the server)
scripts/                             dev helpers (e.g. fetch typst/tinymist binaries into .tools/)
```

Module ownership (to avoid collisions while building in parallel): `core` owns `packages/shared` (additive changes OK for others) and everything in `apps/server/src` except `compile/`, `mcp/`, `lsp/`. Infra owns Docker/compose/env/README/scripts. Web owns `apps/web`.

Each of `compile`, `mcp`, `lsp` exports `export const mount: Mount` (see `context.ts`) from `src/<module>/index.ts`; the composition root calls them. `core` provides stub versions that return 501 until replaced.

## Data model

* **Project**: id = 10 chars `[a-z0-9]`, name, createdAt, updatedAt, mainFile (default `main.typ`).
* **Text files** (extensions in `TEXT_EXTENSIONS`: typ, bib, yml, json, csv, toml, txt, md, …) live **only** in the project's Y.Doc (`Y.Map "files"` path → `Y.Text`). Yjs updates are persisted in SQLite (`yjs_updates` log, compacted periodically / on idle).
* **Assets** (everything else: images, pdfs, fonts, …) are blobs in S3, **content-addressed**: key `projects/<projectId>/blobs/<sha256>`. The Y.Doc `Y.Map "assets"` maps path → `AssetMeta{hash,size,mime,updatedAt}` so all clients get live updates. Uploading/moving/deleting an asset is a REST call; the server writes S3 first, then updates the Y.Map.
* **Custom fonts** = assets under `fonts/` with extension ttf/otf/ttc (`isFontPath`). Used by browser preview and the server CLI (`--font-path <workspace>/fonts`).
* **Directories** are implicit from paths; empty ones are recorded in `Y.Map "dirs"`.
* **Versions**: SQLite table, full JSON snapshot of text files + asset map (assets themselves are deduped by hash in S3). Auto-snapshot when a project changed and ≥5 min since the last auto snapshot (checked on persistence ticks/doc idle), thinned to keep history bounded; manual named snapshots; restore creates a `pre-restore` snapshot, then applies the version to the live Y.Doc in one transaction (origin `"restore"`).
* Y.Doc layout constants live in `packages/shared/src/ydoc.ts`. Path rules in `paths.ts` (`normalizePath` MUST be applied to every user-supplied path on the server).

## Identity (no accounts)

* `GET /api/session` → `SessionInfo`: a fresh random identity (`randomIdentity()` from shared; server may avoid names currently connected) + the caller's IP.
* The web app stores `{name, icon, color}` in `localStorage`, user can edit name/re-roll icon/colour in a small popover. Shows IP of every collaborator in the presence list (hover card / tooltip: name, icon, IP, which file they are in) and the user's own IP in their profile popover.
* Awareness state = `AwarenessState` (`user: ClientIdentity`, `file`). On collision with a name already present, the client re-rolls.
* Server derives the IP from `X-Forwarded-For` (first hop) / `X-Real-IP` / socket remote address. **`ctx.identityFromRequest(req)`** builds a `ClientIdentity` from headers `X-Collab-Name`, `X-Collab-Icon`, `X-Collab-Color` (URL-encoded) plus the IP. The web client sends these headers on every mutating REST call; versions/last-editor record them.
* MCP/agent writes are attributed to `{name: <MCP clientInfo.name> + " (agent)", icon: "robot", kind: "agent", ip}` and shown as a transient collaborator via `store.announcePresence` while they edit.

## Network surface

### REST (JSON; errors: `{error:{code,message}}` with proper HTTP status)

```
GET    /api/health                                   {ok:true, version}
GET    /api/session                                  SessionInfo
GET    /api/config                                   {publicUrl, mcpUrl, version, typstVersion}   (for the "Connect AI agent" dialog)

GET    /api/projects                                 ProjectSummary[] (sorted by updatedAt desc)
POST   /api/projects        {name, templateId?}      ProjectSummary
GET    /api/projects/:id                             ProjectSummary
PATCH  /api/projects/:id    {name?, mainFile?}       ProjectSummary
DELETE /api/projects/:id
GET    /api/templates                                TemplateSummary[]
POST   /api/projects/import   multipart zip (+name)  ProjectSummary           (zip → text files + assets)
GET    /api/projects/:id/export.zip                  zip of whole project

GET    /api/projects/:id/tree                        TreeEntry[]
GET    /api/projects/:id/files/*path                 text/plain raw content (404 if missing)
PUT    /api/projects/:id/files/*path    body=text    create/replace text file
POST   /api/projects/:id/move   {from,to}            files/assets/dirs
POST   /api/projects/:id/dirs   {path}               mkdir
DELETE /api/projects/:id/files/*path                 delete file/asset/dir (recursive)
PUT    /api/projects/:id/assets/*path   body=bytes   upload asset (Content-Type respected; also multipart `file`); returns AssetMeta
GET    /api/projects/:id/assets/*path                streams bytes, Content-Type, ETag=hash, Cache-Control immutable-ish, supports Range

GET    /api/projects/:id/versions                    VersionSummary[]
POST   /api/projects/:id/versions {label?}           create manual snapshot
GET    /api/projects/:id/versions/:vid               Version (full content, for diff view)
POST   /api/projects/:id/versions/:vid/restore

POST   /api/projects/:id/compile {format,pages?,ppi?}   (compile module) pdf → application/pdf body; png/svg → multipart/JSON; always returns diagnostics in `X-Typst-Diagnostics` header (JSON) or JSON body when ?json=1
GET    /api/projects/:id/export.pdf                  (compile module) compiled PDF, `Content-Disposition: attachment`
GET    /api/projects/:id/check                       (compile module) CompileResult JSON (diagnostics)

GET    /api/packages/preview/:file                   file = `<name>-<version>.tar.gz`; proxy+disk cache of https://packages.typst.org/preview/<file>
GET    /api/packages/index.json                      proxy+cache (1h) of https://packages.typst.org/preview/index.json
GET    /api/fonts/default                            (optional) list of bundled default fonts the browser preview loads, if self-hosted
```

Everything else falls through to the SPA (`index.html`) when `WEB_DIST_DIR` is set.

### WebSockets

```
/ws/yjs/:projectId     y-websocket protocol (messageSync=0, messageAwareness=1, queryAwareness=3). Client: `new WebsocketProvider("<origin>/ws/yjs", projectId, doc)`.
/ws/lsp/:projectId     tinymist bridge. Text frames = raw LSP JSON-RPC messages (no Content-Length headers). One tinymist process per WS connection.
```

**LSP bridge details** (module `lsp`): server leases the project workspace (`store.acquireWorkspace`), spawns `tinymist lsp` (stdio) with cwd = workspace dir, and translates between WS text frames and `Content-Length` framed stdio. The client uses virtual root URI `file:///project/` + path; the bridge rewrites `file:///project/` ↔ `file://<workspaceDir>/` in both directions (including in `initialize.rootUri`/`workspaceFolders`, params, results, `textDocument/publishDiagnostics`, `workspace/*` etc.). Open documents are synced by the client with ordinary `didOpen/didChange` (client text is newer than disk); other files are read from the workspace dir, which the server keeps in sync with the Y.Doc (debounced ~100 ms) and the bridge sends `workspace/didChangeWatchedFiles` for changes. Kill the child on socket close; handle crashes (close socket with reason, client reconnects with backoff).

### MCP (`/mcp`, Streamable HTTP, stateless, no auth)

Built with `@modelcontextprotocol/sdk`. Mounted on Hono at `POST/GET/DELETE /mcp`. Tools (every tool takes `project` = project id or exact name where it makes sense; tool results are compact, helpful text; errors set `isError`):

* Projects: `list_projects`, `create_project(name, template?)`, `get_project(project)` (name, mainFile, tree), `rename_project`, `delete_project`
* Files: `list_files(project, path?)`, `read_file(project, path, startLine?, endLine?)` (line-numbered option), `write_file(project, path, content)`, `edit_file(project, path, edits[{oldText,newText,replaceAll?}])`, `create_directory`, `move_path(from,to)`, `delete_path`, `search(project, query, regex?, caseSensitive?)`, `set_main_file`
* Assets: `list_assets`, `upload_asset(project, path, base64? | url?)`, `read_asset(project, path)` (images returned as MCP image content)
* Compile: `compile(project)` → ok/errors/warnings with `file:line:col` + source excerpt + hints and page count; `render_page(project, page=1, ppi=110)` → **PNG as MCP image content** so agents can *see* the document; `export_pdf(project)` → URL to download (`<publicUrl>/api/projects/<id>/export.pdf`) as text/resource_link
* Versions: `list_versions`, `create_version(label)`, `restore_version`
* Prompts/resources: a `typst-authoring-tips` prompt, and per-project resources `typst://<project>/<path>` (optional)
Edits go through `ProjectStore` (live Y.Doc) so human collaborators see agent edits in real time, and the agent appears in presence while working.

## Browser app (apps/web)

* React 18/19 + Vite + TypeScript. Routes: `/` (project browser), `/p/:projectId` (workspace; open file in `?file=`), 404.
* **Home**: project grid/list with search + sort, big "New project" with template picker (blank, article, report, CV/resume, letter, slides, …), import ZIP, rename/delete, relative "last edited" + last editor.
* **Workspace**: top bar (project name inline-rename, presence avatars stack with IP hover cards, connection state, Versions, Share/Connect-AI (MCP URL + ready-to-copy config for Claude Code / Claude Desktop / Cursor / generic), Export (PDF, ZIP, PNG), Theme, Compile status), left sidebar (file tree w/ drag-drop upload, create/rename/delete/move, set-as-main, fonts & assets sections, outline panel from LSP `documentSymbol`), center CodeMirror editor with tabs, right resizable preview (continuous pages, zoom/fit-width, page indicator, click-to-jump source ↔ preview when possible, error/warning overlay + problems panel), bottom status bar.
* **Editor** (the key feature): Typst syntax highlighting (Lezer/TextMate-grade, incl. math/markup/code modes + embedded raw-block languages), LSP-powered completion (functions, params, labels, refs, files/paths, `@preview` packages + versions, symbols/emoji in math), hover docs, signature help, diagnostics (squiggles + gutter + problems list), go-to-definition (+ cmd-click), find references, rename symbol, document symbols/outline, formatting (format on demand / on save shortcut), code actions, snippet library (`#set`, `#show`, figure, table, equation, `#let`, …), smart bracket/`$`/`*`/`_` pairing, markup shortcuts (Cmd-B bold, Cmd-I italic, Cmd-K link…, heading promote/demote, list continuation), multi-cursor, vim-mode toggle (optional), search/replace, project-wide search (Cmd-Shift-F), command palette (Cmd-K / Cmd-P file switcher), minimap-free clean UI, themes (light + dark; follow system), font ligature-friendly monospace, word-count, line wrap, remote cursors/selections with name flags (identity from above).
* **Preview**: `@myriaddreamin/typst.ts` compiler+renderer WASM, loaded from own bundle (no 3rd-party CDN at runtime). Source files from Y.Doc (`addSource`), assets/fonts fetched from `/api/projects/:id/assets/*` (cached by hash) and mapped into the VFS, packages fetched from `/api/packages/preview/*` through the server proxy. Recompile debounced (~120 ms) on any local or remote change, incremental rendering, compile off the main thread (worker). Compile errors surfaced in-preview and fed into the Problems panel.
* **Collab**: `y-codemirror.next` with per-file `Y.Text`, `y-websocket` provider, awareness for cursors/selections/"who's in which file".
* **Design**: must look polished and distinctive (not generic admin-template). Typography-forward, calm paper-like light theme + refined dark theme, restrained accent, smooth micro-interactions, great empty states, keyboard-first, responsive down to tablet (single-pane toggle between editor/preview on narrow screens). Use the `impeccable` / `frontend-design` skills.

## Deployment

* `docker-compose.yml` at repo root: services `app` (built from `Dockerfile`: bun runtime, `typst` + `tinymist` binaries pinned to versions matching the browser `typst.ts` compiler version, built SPA), `minio` (S3 + console), `minio-init` (creates bucket, one-shot), volumes for `/data` and MinIO data. `docker compose up -d --build` must be all that's needed; ports: app 3000, MinIO console 9001 (S3 API 9000 internal only unless exposed). Healthchecks + `depends_on: condition: service_healthy`. All settings via `.env` with sensible defaults (`.env.example` documents them).
* Env vars: `PORT`, `DATA_DIR`, `PUBLIC_URL`, `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE`, `TYPST_BIN`, `TINYMIST_BIN`, `PACKAGE_CACHE_DIR`, `WEB_DIST_DIR`, `MINIO_ROOT_USER/PASSWORD`.
* Typst version coupling: the browser compiler (typst.ts WASM) defines the Typst language version users see in preview; pin the server `typst` CLI + `tinymist` to the closest compatible versions and document it. (Local dev machine has typst 0.15.1; tinymist not installed — `scripts/fetch-tools.sh` should download dev binaries into `.tools/`.)

## Non-goals

Accounts/auth/permissions, billing, comments/threads, git integration, mobile apps.

## Core implementation notes (contract additions & behaviour)

Additive changes to the contract (everything else is as specified above):

* `ProjectStore.getAsset(projectId, path, range?)` takes an optional inclusive byte `range`; the stream then contains only that slice (used for HTTP Range).
* Domain errors live in `apps/server/src/core/errors.ts` (`AppError` base with `status`/`code`; `NotFoundError`, `ValidationError`, `ConflictError`, `TooLargeError`, `EditError`, `UpstreamError`). `editText` throws `EditError` (HTTP 422 `edit_failed`). `normalizePath` failures surface as `InvalidPathError` (HTTP 400 `invalid_path`).
* WebSocket routes: `import { upgradeWebSocket } from "../core/ws"`; `index.ts` serves with the matching Bun `websocket` handler and passes `{ server }` as the Hono env (`serve()` in `core/app.ts`).
* REST details not spelled out above: mutating endpoints that return no resource answer `{ok:true}` (PUT file also `size`); `POST /api/projects` → 201; `POST /api/projects/import` accepts multipart (`file`, optional `name`) or a raw `application/zip` body (`?name=`), strips a single wrapping folder, skips junk/invalid entries (listed in `skipped` in the response) and records an `import` version; asset responses use `ETag: "<sha256>"` + `Cache-Control: private, no-cache` (cheap 304s), `Accept-Ranges: bytes`; SVG/HTML assets are served with a sandboxing CSP.
* Awareness: the server never rewrites client awareness states (no IP stamping); `announcePresence` adds a transient entry with `user.kind = "agent"` (ttl capped at 25 s, no-op when nobody is connected to the project).
* Y transaction origins: server writes `"server"`, restores `"restore"`, websocket peers use their connection object (→ `ChangeEvent.origin = "client"`).
* `ProjectSummary.updatedAt`/`lastEditor`/`fileCount`/`mainFile` are mirrored from the live doc into SQLite (≈1 s debounce, flushed before every project read and on eviction/shutdown).
* Persistence: every Yjs update is appended to `yjs_updates` synchronously; the log is compacted into one row after 10 s idle, at 500 rows, on eviction and on shutdown. Idle docs are evicted after 30 s without references.
* Versions: auto snapshot when changed and ≥5 min since the latest version (any kind; unchanged content is skipped via a content hash); thinning keeps all auto snapshots for 24 h, one per hour for 7 days, one per day afterwards (max 200); manual / pre-restore / import versions are never thinned. Blobs not referenced by the live doc or any version and older than 1 h are garbage-collected (at most every 6 h per project, when its doc is evicted).
* Workspaces: `<DATA_DIR>/workspaces/<projectId>/`, wiped on server start; one shared materialization per project, ref-counted leases, deleted 5 min after the last lease is released. Only files the server wrote are ever deleted (compiler outputs placed in the directory are left alone). Paths from the doc are re-validated before touching disk. `flush()` rejects if the latest sync could not write something (e.g. a missing S3 blob).
* Env: additionally `LOG_LEVEL` (`debug|info|warn|error`, default `info`); `S3_ACCESS_KEY_ID`/`S3_SECRET_ACCESS_KEY` fall back to `MINIO_ROOT_USER`/`MINIO_ROOT_PASSWORD`; defaults: `PORT=3000`, `DATA_DIR=./data`, `S3_ENDPOINT=http://localhost:9000`, `S3_BUCKET=typst-collab`, `S3_REGION=us-east-1`, `S3_FORCE_PATH_STYLE=true`. The bucket is created on startup (retries for 60 s while MinIO boots).
* Built-in templates (`apps/server/src/core/templates/<id>/`, each with `meta.json`): `blank`, `article`, `report`, `cv`, `letter`, `lecture-notes`, `homework`, `slides` — all verified to compile warning-free with the Typst CLI (`test/templates.test.ts`) and use only built-in fonts/features.
