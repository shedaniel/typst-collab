# typst-collab — Architecture & Contract

A self-hosted, project-based, real-time collaborative Typst editor. Accounts and per-project roles are on by default (`AUTH_MODE=accounts`, **see `docs/AUTH.md`**: sessions, ownership, members, share links, quotas, MCP tokens, route policy table, read-only Yjs, hardening). With `AUTH_MODE=none` there are **no accounts and no authentication** (internal networks): every browser session gets a random identity (name + avatar icon + color), shown in presence along with the client's IP address. The sections below describe the data model and the network surface as they behave in `none` mode; `accounts` mode adds the auth layer on top without changing the data model (Y.Doc, S3, REST shapes) and adds the routes summarised under *Network surface > Accounts routes*. Operator-facing documentation: [README](../README.md), [CONFIGURATION](CONFIGURATION.md) (every environment variable), [OPERATIONS](OPERATIONS.md), [MCP](MCP.md).

## Decisions (made with the user)

| Area | Decision |
|---|---|
| Editor | CodeMirror 6 + **tinymist** LSP (server-side, over WebSocket): completion, diagnostics, hover, signature help, symbols/outline, go-to-def, rename, formatting (typstyle built into tinymist) |
| Rendering | **In-browser WASM** (`@myriaddreamin/typst.ts`), incremental, vector live preview. Server also has the `typst` CLI for PDF export, PNG renders and MCP compile |
| Collaboration | **Yjs CRDT**, one Y.Doc per project, y-websocket wire protocol, cursors + selections + presence |
| Access | `accounts` (default): sign-in, owner/editor/commenter/viewer per project, admin, share links and guests, invites, quotas; `none`: open project list, anyone can open/edit anything. See docs/AUTH.md |
| Backend | TypeScript on **Bun** + **Hono**; **SQLite** (`bun:sqlite`) for metadata/Yjs updates/versions |
| Assets | **MinIO** (S3) in docker compose; Bun's built-in `S3Client` |
| MCP | Streamable-HTTP MCP server at `/mcp`: files & project CRUD, compile & diagnostics (+PNG page renders); open in `none` mode, personal API tokens (read/write scope, optional project) in `accounts` mode |
| Extras | Version history & restore, `@preview` packages (server-side proxy+cache), ZIP import/export + templates, custom fonts |

## Repo layout

```
docker-compose.yml  docker-compose.override.yml  docker-compose.tailscale.yml  docker-compose.dev.yml  Dockerfile  .env.example  README.md
docs/ARCHITECTURE.md                 (this file)
docs/AUTH.md                         accounts, roles, sharing, quotas, MCP tokens: the contract + API appendix
docs/CONFIGURATION.md  OPERATIONS.md  MCP.md    operator documentation (every variable, admin/backup/troubleshooting, agents)
packages/shared/                     types (incl. auth.ts), path rules, Yjs doc layout, identity generator   (@typst-collab/shared)
apps/server/src/
  index.ts                           composition root: builds AppContext, mounts everything, Bun.serve
  context.ts                         THE CONTRACT between server modules (interfaces)
  core/**                            config, sqlite, s3, Yjs doc manager + ws, ProjectStore impl, REST, versions, templates, zip, packages proxy, static SPA, runtime caps
  auth/**                            accounts layer: config, authorize() + ROUTE_POLICY, users/sessions/shares/invites/tokens, limits & usage, rate limits, audit, admin routes
  cli/admin.ts                       `bun run admin ...` (reset-password, create-user, list-users)
  compile/**                         CompileService impl (typst CLI) + REST compile/export routes
  mcp/**                             MCP server (/mcp)
  cite/**                            citation lookup (/api/cite/lookup): DOI/arXiv/ISBN -> BibTeX
  lsp/**                             tinymist <-> WebSocket bridge (/ws/lsp/:projectId)
apps/web/                            React + Vite SPA (builds to apps/web/dist, served by the server; features/auth/** holds the accounts UI)
scripts/                             dev helpers (fetch typst/tinymist/fonts into .tools/, dev.sh, precompress-dist.ts, loadtest/)
```

Module ownership (to avoid collisions while building in parallel): `core` owns `packages/shared` (additive changes OK for others) and everything in `apps/server/src` except `auth/`, `compile/`, `mcp/`, `lsp/`. Infra owns Docker/compose/env/README/scripts. Web owns `apps/web`.

Each of `compile`, `mcp`, `lsp` exports `export const mount: Mount` (see `context.ts`) from `src/<module>/index.ts`; the composition root calls them. `core` provides stub versions that return 501 until replaced.

## Data model

* **Project**: id = 10 chars `[a-z0-9]`, name, createdAt, updatedAt, mainFile (default `main.typ`).
* **Text files** (extensions in `TEXT_EXTENSIONS`: typ, bib, yml, json, csv, toml, txt, md, …) live **only** in the project's Y.Doc (`Y.Map "files"` path → `Y.Text`). Yjs updates are persisted in SQLite (`yjs_updates` log, compacted periodically / on idle).
* **Assets** (everything else: images, pdfs, fonts, …) are blobs in S3, **content-addressed**: key `projects/<projectId>/blobs/<sha256>`. The Y.Doc `Y.Map "assets"` maps path → `AssetMeta{hash,size,mime,updatedAt}` so all clients get live updates. Uploading/moving/deleting an asset is a REST call; the server writes S3 first, then updates the Y.Map.
* **Custom fonts** = assets under `fonts/` with extension ttf/otf/ttc (`isFontPath`). Used by browser preview and the server CLI (`--font-path <workspace>/fonts`).
* **Font pack** (`FONT_DIR`, baked into the image by the Dockerfile `fonts` stage / `scripts/font-pack.sh`, `FONT_PACK=basic|full`, licences in `FONTS-LICENSES.md`): server-wide open-licence fonts. `typst compile` gets `--font-path <workspace>/fonts --font-path $FONT_DIR` and tinymist `fontPaths: [<workspace>/fonts, $FONT_DIR]` (project fonts first, so they win on family collisions); the browser lists the pack via `/api/fonts/default` and fetches faces on demand from `/api/fonts/files/:file`.
* **Directories** are implicit from paths; empty ones are recorded in `Y.Map "dirs"`.
* **Versions**: SQLite table, full JSON snapshot of text files + asset map (assets themselves are deduped by hash in S3). Auto-snapshot when a project changed and ≥5 min since the last auto snapshot (checked on persistence ticks/doc idle), thinned to keep history bounded; manual named snapshots; restore creates a `pre-restore` snapshot, then applies the version to the live Y.Doc in one transaction (origin `"restore"`).
* **Web-only shared state in the Y.Doc** (the server just persists it): `meta.wordCountExclude` (string[] of paths/globs excluded from the word count), `meta.spellLang` (`"auto"` or a language code for spell checking) and a `Y.Array<string>` named `dictionary` (the project dictionary, words every collaborator has added). Also `meta.reviewedSessions` (string[] of agent-session baseline version ids marked reviewed in review mode) and `Y.Map "authors"` (String(clientID) → `{id?, name, icon, color, kind, at?}`; the server also writes entries for agents' virtual client ids, see the web collaboration layer below). Personal dictionaries and editor preferences stay in `localStorage`.
* Y.Doc layout constants live in `packages/shared/src/ydoc.ts`. Path rules in `paths.ts` (`normalizePath` MUST be applied to every user-supplied path on the server).

## Identity (`AUTH_MODE=none`)

In `accounts` mode none of this applies: the identity is the account (or the guest session of a share link), stamped by the server into awareness, REST actors and thread authors; the `X-Collab-*` headers are ignored and the client address follows `TRUST_PROXY` (see *Auth layer*).

* `GET /api/session` → `SessionInfo`: a fresh random identity (`randomIdentity()` from shared; server may avoid names currently connected) + the caller's IP.
* The web app stores `{name, icon, color}` in `localStorage`, user can edit name/re-roll icon/colour in a small popover. Shows IP of every collaborator in the presence list (hover card / tooltip: name, icon, IP, which file they are in) and the user's own IP in their profile popover.
* Awareness state = `AwarenessState` (`user: ClientIdentity`, `file`). On collision with a name already present, the client re-rolls.
* In `none` mode the server derives the IP from `X-Forwarded-For` (first hop) / `X-Real-IP` / socket remote address. **`ctx.identityFromRequest(req)`** builds a `ClientIdentity` from headers `X-Collab-Name`, `X-Collab-Icon`, `X-Collab-Color` (URL-encoded) plus the IP. The web client sends these headers on every mutating REST call; versions/last-editor record them.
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
GET    /api/projects/:id/blobs/:sha256               raw asset bytes by content hash, only if the live doc or a version of this project references it (404 otherwise); immutable cache (used to compile old versions for the page diff)

GET    /api/projects/:id/versions[?kind=agent]       VersionSummary[] (optional kind filter)
POST   /api/projects/:id/versions {label?}           create manual snapshot
GET    /api/projects/:id/versions/:vid               Version (full content, for diff view)
POST   /api/projects/:id/versions/:vid/restore

POST   /api/projects/:id/compile {format,pages?,ppi?,standard?,tagged?,pdf?:PdfExportOptions}   (compile module; `pages` may also be a range string "1-3,5") pdf → application/pdf body; png/svg → multipart/JSON; always returns diagnostics in `X-Typst-Diagnostics` header (JSON) or JSON body when ?json=1
GET    /api/projects/:id/export.pdf                  (compile module) compiled PDF, `Content-Disposition: attachment`
                                                     query: ?standard=<PdfStandard>&tagged=1|0&pages=1-3,5,8-&main=   (PdfExportOptions)
GET    /api/projects/:id/export-options              (compile module) ExportCapabilities {standards: PdfStandard[], supportsTags, supportsPages} of the installed typst
GET    /api/projects/:id/export.png.zip?ppi=&pages=  (compile module) zip of page-01.png, page-02.png, … (pages: closed ranges, e.g. 1-3,5)
GET    /api/projects/:id/export.svg.zip?pages=       (compile module) zip of page-01.svg, …
GET    /api/projects/:id/check                       (compile module) CompileResult JSON (diagnostics)

GET    /api/projects/:id/activity?limit=50&before=<ts>   ActivityEvent[] newest first (limit 1..500; before = exclusive bound on `at`, for paging)
GET    /api/projects/:id/activity/stream             SSE: `event: activity` / `data: <ActivityEvent JSON>` / `id: <event id>`; aggregated edit events are re-sent
                                                     with the SAME id when updated in place (clients upsert by id); `event: ready` on connect; `: hb` comment every 20 s
GET    /api/cite/lookup?q=<doi|doi.org URL|arXiv id/URL|ISBN>[&project=<id>][&keys=a,b]   CiteLookupResult (cite key de-duplicated against the
                                                     project's .bib keys / `keys`); 400 unrecognized input, 404 unknown id, 502 upstream unreachable, 504 timeout

GET    /api/packages/preview/:file                   file = `<name>-<version>.tar.gz`; proxy+disk cache of https://packages.typst.org/preview/<file>
GET    /api/packages/index.json                      proxy+cache (1h) of https://packages.typst.org/preview/index.json
GET    /api/fonts/default                            [{family, style, weight, file, size, cjk}] faces of the server font pack (FONT_DIR), parsed from the sfnt name tables at startup; a .ttc yields one entry per face; [] when no pack
GET    /api/fonts/files/:file                        raw ttf/otf/ttc of the pack (strict file-name whitelist, immutable cache, ETag, Range) – the browser preview loads fonts from here on demand
```

Everything else falls through to the SPA (`index.html`) when `WEB_DIST_DIR` is set.

In `accounts` mode every route above additionally needs a principal with the right project role (`auth/policy.ts` `ROUTE_POLICY`: a project without access answers 404, too low a role 403, no session 401), and the responses carry `X-RateLimit-*` headers. `/api/health` and `GET /api/auth/config` are public.

#### Accounts routes (summary; exact shapes in docs/AUTH.md section 17)

```
GET    /api/auth/config                              public: {mode, registration, setupRequired, guestEditLinks, guestExport, usersCanInvite, showIps, version}
POST   /api/auth/login | logout | logout-all | change-password | register   GET/PATCH /api/auth/me   GET /api/auth/sessions  DELETE /api/auth/sessions/:id
POST   /api/shares/resolve   POST /api/shares/:token/join       public share-link entry (guest session or membership)
GET    /api/invites/:token   POST /api/invites/:token/register   public invite landing / account creation
GET    /api/users/lookup?q=                          user search for the Share dialog
GET/PUT/DELETE  /api/projects/:id/members[/:userId]   POST /api/projects/:id/transfer   POST /api/projects/:id/clone   GET /api/projects/:id/access|usage
GET/POST/PATCH/DELETE  /api/projects/:id/shares[/:linkId]                   share links
GET/POST  /api/projects/:id/threads ... (replies, resolve, accept, reject, message edit/delete)   comments for roles that cannot write the Y.Doc
DELETE /api/projects/:id/versions/:vid    POST /api/projects/:id/versions/prune
GET    /api/account/usage    GET/POST/PATCH/DELETE /api/account/tokens[/:id]  MCP API tokens
GET/POST/PATCH/DELETE  /api/admin/users[/:id[/reset-password|sessions]]   /api/admin/invites   /api/admin/settings   /api/admin/projects   /api/admin/audit   /api/admin/tokens   POST /api/admin/usage/recompute
```

### WebSockets

```
/ws/yjs/:projectId     y-websocket protocol (messageSync=0, messageAwareness=1, queryAwareness=3). Client: `new WebsocketProvider("<origin>/ws/yjs", projectId, doc)`.
/ws/lsp/:projectId     tinymist bridge. Text frames = raw LSP JSON-RPC messages (no Content-Length headers). One tinymist process per WS connection.
```

**LSP bridge details** (module `lsp`): server leases the project workspace (`store.acquireWorkspace`), spawns `tinymist lsp` (stdio) with cwd = workspace dir, and translates between WS text frames and `Content-Length` framed stdio. The client uses virtual root URI `file:///project/` + path; the bridge rewrites `file:///project/` ↔ `file://<workspaceDir>/` in both directions (including in `initialize.rootUri`/`workspaceFolders`, params, results, `textDocument/publishDiagnostics`, `workspace/*` etc.). Open documents are synced by the client with ordinary `didOpen/didChange` (client text is newer than disk); other files are read from the workspace dir, which the server keeps in sync with the Y.Doc (debounced ~100 ms) and the bridge sends `workspace/didChangeWatchedFiles` for changes. Kill the child on socket close; handle crashes (close socket with reason, client reconnects with backoff).

**Source ↔ preview mapping** (bridge-local JSON-RPC requests, never forwarded to tinymist; `lsp/jump.ts`): `typstCollab/jumpFromClick {page, x, y}` (1-based page, pt from the page's top-left) → `{uri, line, character, endLine, endCharacter} | null`, and `typstCollab/jumpFromCursor {uri, line, character}` → `[{page, x, y}]` (y = baseline; every place the source renders, e.g. a heading and its TOC entry). They run Typst's own `jump_from_click` / `jump_from_cursor` through a headless tinymist preview task (`tinymist.doStartPreview`, data-plane WebSocket on 127.0.0.1, started on first use per connection, restarted when the main file changes): click → `src-point` on the data plane → tinymist's `window/showDocument` (answered by the bridge); cursor → `tinymist.scrollPreview panelScrollTo` → `jump,` data-plane message. Misses answer null/`[]` after ≤ 0.9 s. The bridge drops the preview task's `tinymist/documentOutline` notifications.

### MCP (`/mcp`, Streamable HTTP, stateless, token in accounts mode)

Built with `@modelcontextprotocol/sdk`. Mounted on Hono at `POST/GET/DELETE /mcp`. `none` mode: open (the agent's name comes from `X-Collab-Name` / `clientInfo`). `accounts` mode: `Authorization: Bearer tcp_...` (API token of an account; scope read or write, optional single project); every tool runs through a principal-scoped view of the store (`auth/scoped.ts`), read/write is classified per tool in `mcp/access.ts` (`TOOL_ACCESS`, a tool cannot be registered unclassified) and `export_pdf` returns a signed 10-minute link. See docs/MCP.md. Tools (every tool takes `project` = project id or exact name where it makes sense; tool results are compact, helpful text; errors set `isError`):

* Projects: `list_projects`, `create_project(name, template?)`, `get_project(project)` (name, mainFile, tree), `rename_project`, `delete_project`
* Files: `list_files(project, path?)`, `read_file(project, path, startLine?, endLine?, lineNumbers?, startColumn?, endColumn?, maxLineLength?)` (whole lines, never shortened silently: lines > 20,000 chars / output > ~200 KB are cut with a `[cut]` note naming the parameters for the rest), `write_file(project, path, content)`, `edit_file(project, path, edits[{oldText,newText,replaceAll?}])`, `create_directory`, `move_path(from,to)`, `delete_path`, `search(project, query, regex?, caseSensitive?)`, `set_main_file`
* Assets: `list_assets`, `upload_asset(project, path, base64? | url?)`, `read_asset(project, path)` (images returned as MCP image content)
* Compile: `compile(project)` → ok/errors/warnings with `file:line:col` + source excerpt + hints and page count; `render_page(project, page=1, ppi=110)` → **PNG as MCP image content** so agents can *see* the document; `export_pdf(project)` → URL to download (`<publicUrl>/api/projects/<id>/export.pdf`; in `accounts` mode with `?exp=&sig=` signed for 10 minutes; `embed: true` also returns the PDF inline when under 5 MB) as text/resource_link
* Versions: `list_versions`, `create_version(label)`, `restore_version`
* Line editing: `replace_lines(project, path, startLine, endLine, newText, expectedFirstLine?, expectedLastLine?)` (guards → conflict error showing the current lines), `insert_text(project, path, text, afterLine | beforeLine | atStart | atEnd | afterQuote | beforeQuote, occurrence?)`, `move_lines(project, fromPath, startLine, endLine, toPath, <position>, separate?, expectedFirstLine?)` (atomic cut+insert, target file created if missing, blank-line tidy, threads inside the block re-anchored)
* Document: `locate(project, label? | query?)` (kind, number, caption/text, page, definition file:line, pages + source lines of `@ref`s), `document_outline(project, maxLevel?)` (headings with numbering, page, file:line)
* Every write tool (`write_file`, `edit_file`, `move_path`, `delete_path`, line tools, `accept_suggestion`) appends "Comment threads affected:" listing threads whose anchored text was deleted (`⚠ … last known quote`) or changed, and threads re-anchored with their file / moved lines (`↪`).
* Own work: `list_my_changes(project)` (the calling agent's recorded changes in its current session), `undo_my_changes(project, changeIds? | all)` (reverts against the live text, collaborators' edits kept, conflicts reported)
* Review: `list_comments(project, file?, includeResolved?, needsResponse?, unreadOnly?, since?)` (per thread: message count, last author + time, `N new since your last message`, `needs your response`, `anchor lost; last known quote: …`; "you" = the calling agent identity), `reanchor_comment(project, threadId, file, quote+occurrence? | line | startLine/endLine)`, `add_comment(project, file, text?, kind=comment|suggestion|pin, quote?+occurrence? | line? | startLine/endLine, replacement?)`, `reply_to_comment(project, threadId, text)`, `resolve_comment(project, threadId, resolved=true)`, `accept_suggestion(project, threadId)`, `get_activity(project, limit=30)`
* `export_pdf` also takes `standard`, `tagged`, `pages` (validated up front; the link carries them as query params)
* Prompts/resources: a `typst-authoring-tips` prompt, and per-project resources `typst://<project>/<path>` (optional)
Edits go through `ProjectStore` (live Y.Doc) so human collaborators see agent edits in real time, and the agent appears in presence while working.

## Browser app (apps/web)

* React 18/19 + Vite + TypeScript. Routes: `/` (project browser), `/p/:projectId` (workspace; open file in `?file=`), 404; in `accounts` mode also `/login`, `/setup` (forced password change), `/register`, `/invite/:token`, `/s/:token` (share-link entry), `/account` (profile, sessions, storage, agent tokens) and `/admin/{users,invites,projects,settings,audit}`. The SPA asks `GET /api/auth/config` once at boot and adapts; in `none` mode none of those screens exist.
* **Home**: project grid/list with search + sort, big "New project" with template picker (blank, article, report, CV/resume, letter, slides, …), import ZIP, rename/delete, relative "last edited" + last editor.
* **Workspace**: top bar (project name inline-rename, presence avatars stack with IP hover cards, connection state, Versions, Share/Connect-AI (MCP URL + ready-to-copy config for Claude Code / Claude Desktop / Cursor / generic), Export (PDF, ZIP, PNG), Theme, Compile status), left sidebar (file tree w/ drag-drop upload, create/rename/delete/move, set-as-main, fonts & assets sections, outline panel from LSP `documentSymbol`), center CodeMirror editor with tabs, right resizable preview (continuous pages, zoom/fit-width, page indicator, click-to-jump source ↔ preview when possible, error/warning overlay + problems panel), bottom status bar.
* **Editor** (the key feature): Typst syntax highlighting (Lezer/TextMate-grade, incl. math/markup/code modes + embedded raw-block languages), LSP-powered completion (functions, params, labels, refs, files/paths, `@preview` packages + versions, symbols/emoji in math), hover docs, signature help, diagnostics (squiggles + gutter + problems list), go-to-definition (+ cmd-click), find references, rename symbol, document symbols/outline, formatting (format on demand / on save shortcut), code actions, snippet library (`#set`, `#show`, figure, table, equation, `#let`, …), smart bracket/`$`/`*`/`_` pairing, markup shortcuts (Cmd-B bold, Cmd-I italic, Cmd-K link…, heading promote/demote, list continuation), multi-cursor, vim-mode toggle (optional), search/replace, project-wide search (Cmd-Shift-F), command palette (Cmd-K / Cmd-P file switcher), minimap-free clean UI, themes (light + dark; follow system), font ligature-friendly monospace, word-count, line wrap, remote cursors/selections with name flags (identity from above).
* **Preview**: `@myriaddreamin/typst.ts` compiler+renderer WASM, loaded from own bundle (no 3rd-party CDN at runtime). Source files from Y.Doc (`addSource`), assets/fonts fetched from `/api/projects/:id/assets/*` (cached by hash) and mapped into the VFS, packages fetched from `/api/packages/preview/*` through the server proxy. Recompile debounced (~120 ms) on any local or remote change, incremental rendering, compile off the main thread (worker). Compile errors surfaced in-preview and fed into the Problems panel. Page tools (`features/preview/**`): exact Cmd/Ctrl-click → source and strict follow-cursor via the mapping requests above (text matching only as a conservative fallback: unique whole-word matches, ≥ 12 chars, never into TOC/outline entries, headers/footers, footnotes or bibliographies — these regions and the effective page margins come from a probe document `/.typst-collab/probe.typ` that includes the main file and records `page.margin` + `outline.entry`/`footnote.entry`/`bibliography` positions via `metadata`, queried in the compile worker once per artifact on demand); thumbnails, synced scroll, pinch/Ctrl-wheel zoom at the pointer, margin/bleed/baseline/ruler overlays (preferences in `localStorage["typst-collab:preview-tools"]`), presentation mode (Shift-Alt-P). Export dialog (Mod-Shift-E) remembers choices per project in `localStorage["typst-collab:export:<projectId>"]`.
* **Collab**: `y-codemirror.next` with per-file `Y.Text`, `y-websocket` provider, awareness for cursors/selections/"who's in which file".
* **Design**: must look polished and distinctive (not generic admin-template). Typography-forward, calm paper-like light theme + refined dark theme, restrained accent, smooth micro-interactions, great empty states, keyboard-first, responsive down to tablet (single-pane toggle between editor/preview on narrow screens). Use the `impeccable` / `frontend-design` skills.

## Deployment

* `docker-compose.yml` at repo root: services `app` (built from `Dockerfile`: bun runtime, `typst` + `tinymist` binaries pinned to versions matching the browser `typst.ts` compiler version, built SPA), `minio` (S3 + console), `minio-init` (creates bucket, one-shot), volumes for `/data` and MinIO data. `docker compose up -d --build` must be all that's needed; ports: app 3000, MinIO console 9001 (S3 API 9000 internal only unless exposed). Healthchecks + `depends_on: condition: service_healthy`. All settings via `.env` with sensible defaults (`.env.example` documents them).
* Compose files: `docker-compose.yml` (publishes nothing; Coolify and other proxy platforms; `TRUST_PROXY` defaults to 1), `docker-compose.override.yml` (auto-loaded by plain `docker compose up`: publishes the app and the MinIO console, `TRUST_PROXY` 0), `docker-compose.tailscale.yml` (tailscale sidecar, nothing published), `docker-compose.dev.yml` (dev MinIO under its own project name). They all pass the same variables through.
* Env vars: the complete, verified list (auth and cookies, proxy trust, origins, registration, sharing, limits and quotas, rate limits, resource caps, S3, logging, build arguments) is `docs/CONFIGURATION.md`. Loaders: `core/config.ts` (`PORT`, `DATA_DIR`, `PUBLIC_URL`, `S3_*`, `TYPST_BIN`, `TINYMIST_BIN`, `PACKAGE_CACHE_DIR`, `WEB_DIST_DIR`, `FONT_DIR`, `MINIO_ROOT_*` fallbacks), `core/runtime-config.ts` (`MAX_ZIP_MB`, `LSP_MAX_SESSIONS`, `COMPILE_QUEUE_*`, `WS_MAX_BUFFERED_MB`, both modes), `auth/config.ts` (everything else), `core/log.ts` (`LOG_LEVEL`, `LOG_SILENT`).
* Typst version coupling: the browser compiler (typst.ts WASM) defines the Typst language version users see in preview; pin the server `typst` CLI + `tinymist` to the closest compatible versions and document it. (Local dev machine has typst 0.15.1; tinymist not installed — `scripts/fetch-tools.sh` should download dev binaries into `.tools/`.)

## Auth layer (`apps/server/src/auth/`)

* **Modes.** `AUTH_MODE=accounts|none` (`auth/config.ts`). `authorize(principal, action, resource)` (`authorize.ts`) is the only decision point and the only code that knows the mode; in `none` mode it allows everything. `AppContext.auth` is the `AuthService` (hand-built test contexts without it behave as `none`).
* **Request pipeline** (`core/app.ts`): security headers + CSP, CORS (same-origin; `ALLOWED_ORIGINS` only), request log, Origin check (mutating requests and websocket upgrades), principal resolution (session cookie, guest session, or Bearer token on `/mcp`), API rate limit, SHOW_IPS redaction, route guard. The guard enforces `policy.ts` `ROUTE_POLICY` (default-deny; `test/auth-inventory.test.ts` fails on any route missing from it). WebSockets authorise in the upgrade handler (`auth/ws.ts`) and close with 4401/4403/4404 (4429 caps, 4408 slow consumer, 1013 server busy); open connections are re-validated every few seconds and on `AuthService.onAccessChanged`. MCP runs on a principal-scoped store (`auth/scoped.ts`).
* **Modules.** `users.ts`, `sessions.ts`, `passwords.ts` (argon2id), `roles.ts` (role resolver, ownership, members), `sharing.ts` + `shares.ts` + `invites.ts` (links, guests, invites, registration, clone; hashes only), `tokens*.ts` (API tokens for MCP), `limits.ts` + `usage-routes.ts` (quotas, accounting, caps; the store's `WriteGuard`), `limiter.ts` (login lockouts) and `ratelimit.ts` (in-memory windows), `export-links.ts` (HMAC-signed 10-minute export links), `settings.ts` (runtime-overridable settings), `audit.ts`, `admin.ts` (+ `agents.ts`, `profile.ts`), `request.ts` (client address, scheme/host, Origin rules), `cookies.ts`. Admin CLI: `cli/admin.ts`.
* **Data.** SQLite migrations 4-7: `users`, `sessions`, `project_members`, `projects.owner_id`, `share_links`, `invites`, `api_tokens`, `settings`, `project_usage`, `audit_log`, `login_attempts` (later columns for guest sessions, token expiry and last-used address). Migrations are append-only; the first start in `accounts` mode creates the administrator and assigns ownerless projects to them (`AuthService.bootstrap`). The Y.Doc and the S3 layout are unchanged.
* **Identity.** Principals are `user`, `guest` (a share-link session: exactly the link's role), `token` (an account's API token: the owner's current rights, capped by scope/project) or anonymous. Author ids: `u:<userId>`, guests `g:<linkId>:<name>`, agents `agent:<ownerId>:<name>`; legacy `h:<random>` ids keep rendering. `ctx.identityFromRequest` returns the account identity in accounts mode (the `X-Collab-*` headers are ignored there).
* **Client address / proxies.** `TRUST_PROXY=<hops>` (default 0 in the server, 1 in the compose files, 0 in the published-port override): N hops = the N-th entry from the right of `X-Forwarded-For`; `X-Forwarded-Host/-Proto` are only believed when it is above 0. `none` mode keeps the legacy first-hop behaviour.

## Non-goals

Billing, git integration, mobile apps.

## Core implementation notes (contract additions & behaviour)

Additive changes to the contract (everything else is as specified above):

* `ProjectStore.getAsset(projectId, path, range?)` takes an optional inclusive byte `range`; the stream then contains only that slice (used for HTTP Range).
* Domain errors live in `apps/server/src/core/errors.ts` (`AppError` base with `status`/`code`; `NotFoundError`, `ValidationError`, `ConflictError`, `TooLargeError`, `EditError`, `UpstreamError`). `editText` throws `EditError` (HTTP 422 `edit_failed`). `normalizePath` failures surface as `InvalidPathError` (HTTP 400 `invalid_path`).
* WebSocket routes: `import { upgradeWebSocket } from "../core/ws"`; `index.ts` serves with the matching Bun `websocket` handler and passes `{ server }` as the Hono env (`serve()` in `core/app.ts`).
* REST details not spelled out above: mutating endpoints that return no resource answer `{ok:true}` (PUT file also `size`); `POST /api/projects` → 201; `POST /api/projects/import` accepts multipart (`file`, optional `name`) or a raw `application/zip` body (`?name=`), strips a single wrapping folder, skips junk/invalid entries (listed in `skipped` in the response) and records an `import` version; asset responses use `ETag: "<sha256>"` + `Cache-Control: private, no-cache` (cheap 304s), `Accept-Ranges: bytes`; SVG/HTML assets are served with a sandboxing CSP.
* Awareness: the server forces `state.user.ip` of every incoming awareness state to the connection's real IP (X-Forwarded-For first hop / X-Real-IP / socket, `::ffff:` stripped; removal states pass through) and echoes the corrected state back to the sender with `clock + 1` so the client's own entry is fixed too. A connection may only speak for awareness client ids it owns (y-websocket clients reflect received states back; those are dropped). The client-supplied `ip` is ignored. `announcePresence` adds a transient entry with `user.kind = "agent"` (ttl capped at 25 s, no-op when nobody is connected to the project).
* Y transaction origins: server writes `"server"`, restores `"restore"`, websocket peers use their connection object (→ `ChangeEvent.origin = "client"`).
* `ProjectSummary.updatedAt`/`lastEditor`/`fileCount`/`mainFile` are mirrored from the live doc into SQLite (≈1 s debounce, flushed before every project read and on eviction/shutdown).
* Persistence: every Yjs update is appended to `yjs_updates` synchronously; the log is compacted into one row after 10 s idle, at 500 rows, on eviction and on shutdown. Idle docs are evicted after 30 s without references.
* Versions: auto snapshot when changed and ≥5 min since the latest version (any kind; unchanged content is skipped via a content hash); thinning keeps all auto snapshots for 24 h, one per hour for 7 days, one per day afterwards (max 200); manual / pre-restore / import versions are never thinned. Blobs not referenced by the live doc or any version and older than 1 h are garbage-collected (at most every 6 h per project, when its doc is evicted).
* Workspaces: `<DATA_DIR>/workspaces/<projectId>/`, wiped on server start; one shared materialization per project, ref-counted leases, deleted 5 min after the last lease is released. Only files the server wrote are ever deleted (compiler outputs placed in the directory are left alone). Paths from the doc are re-validated before touching disk. `flush()` rejects if the latest sync could not write something (e.g. a missing S3 blob).
* Env: additionally `LOG_LEVEL` (`debug|info|warn|error`, default `info`); `S3_ACCESS_KEY_ID`/`S3_SECRET_ACCESS_KEY` fall back to `MINIO_ROOT_USER`/`MINIO_ROOT_PASSWORD`; defaults: `PORT=3000`, `DATA_DIR=./data`, `S3_ENDPOINT=http://localhost:9000`, `S3_BUCKET=typst-collab`, `S3_REGION=us-east-1`, `S3_FORCE_PATH_STYLE=true`. The bucket is created on startup (retries for 60 s while MinIO boots).
* Built-in templates (`apps/server/src/core/templates/<id>/`, each with `meta.json`): `blank`, `article`, `report`, `cv`, `letter`, `lecture-notes`, `homework`, `slides` — all verified to compile warning-free with the Typst CLI (`test/templates.test.ts`) and use only built-in fonts/features.

## Collaboration features (activity, agent sessions, review threads, export presets, citations)

Contract: `packages/shared/src/collab.ts` (Y.Doc `threads` layout + helpers, `ActivityEvent`, `PdfExportOptions`, `CiteLookupResult`) and `apps/server/src/context.ts`.

**ProjectStore additions** (all thread methods operate on the live Y.Doc, so browsers see them instantly; unknown thread → `NotFoundError` 404):

```ts
listThreads(projectId, opts?: { file?: string; includeResolved?: boolean }): Promise<ThreadInfo[]>      // oldest first
createThread(projectId, { kind, file, from, to, text?, replacement? }, actor): Promise<ThreadInfo>      // UTF-16 offsets; pins: to = from
replyThread(projectId, threadId, text, actor): Promise<ThreadInfo>
resolveThread(projectId, threadId, resolved: boolean, actor): Promise<ThreadInfo>
acceptSuggestion(projectId, threadId, actor): Promise<ThreadInfo>   // ConflictError 409 if not open / anchor gone
rejectSuggestion(projectId, threadId, actor): Promise<ThreadInfo>
listActivity(projectId, { limit?, before? }): Promise<ActivityEvent[]>
subscribeActivity(projectId, listener): () => void
reanchorThread(projectId, threadId, { file, from, to }, actor): Promise<ThreadInfo>
replaceLines(projectId, path, { startLine, endLine, newText, expectedFirstLine?, expectedLastLine? }, actor?): Promise<LineEditResult>   // ConflictError on guard mismatch
insertText(projectId, path, LinePosition & { text }, actor?): Promise<LineEditResult>
moveLines(projectId, { from, startLine, endLine, to, position: LinePosition, separate? }, actor?): Promise<MoveLinesResult>
// ThreadInfo = CommentThread & { range: { from, to, startLine, endLine, text } | null; orphaned: boolean }
//   orphaned = file gone, or a non-empty anchor collapsed because its text was deleted (shared `isAnchorLost`)
// LinePosition = { afterLine? (0 = top) | beforeLine? | atStart? | atEnd? | afterQuote? | beforeQuote?, occurrence? }
```

`CompileOptions.pdf?: PdfExportOptions`; `CompileService.exportCapabilities(): Promise<ExportCapabilities>`; `CompileService.documentIndex(projectId, main?)` → `{ok: true, index: DocumentIndex} | {ok: false, result}`.

**Cleanup-pass contract changes.** `CompileOptions.signal?: AbortSignal` and `CompileService.check(projectId, main?, signal?)`: abort when the requester went away (a queued job is dropped, a running one is killed unless another caller still waits for the same coalesced run; rejects `ClientClosedError`, 499 `client_closed`). The compile limiter is bounded (`COMPILE_QUEUE_MAX` / `COMPILE_QUEUE_TIMEOUT_S`, 503 `busy`). `ProjectStore.putAsset(..., opts?: { sha256? })`: a hash the REST layer computed while reading the body (trusted, server-internal). `AppConfig.runtime` (`core/runtime-config.ts`: `lspMaxSessions`, `compileQueueMax`, `compileQueueTimeoutS`, `wsMaxBufferedMb`, `maxZipMb`) holds the process-wide limits of both auth modes. `DocManager.transact` passes the Yjs transaction to its callback. See docs/AUTH.md section 16 for behaviour.

Shared (`collab.ts`) additions: `makeAnchor(text, file, from, to)`, `setThreadAnchor(doc, threadId, file, from, to)` (re-anchor, quote updated), `isAnchorLost(doc, thread)`.

**Document index (locate / document_outline).** `typst query` serializes elements without locations, so the server pipes a probe source to `typst query - "<__tc_probe>" --field value --one` (stdin: nothing is written to the workspace, collaborators never see it). The probe `#include`s the main file (verified: byte-identical PDF, so pages match) and emits one `#context` metadata with `location().page()` (physical page, as in the PDF / `render_page`), numbering (`numbering(e.numbering, ..counter.at(loc))`), caption/heading body of every heading, every label found in the sources (definitions + `@ref` targets), and every `ref`. File:line comes from scanning the `.typ` sources (label definitions, `@ref` uses, `=` headings matched to the compiled headings by level + text). Cached per project by a hash of all sources + asset hashes + entry file.

**Line edits.** One Y transaction each, applied as minimal Y.Text operations, so collaborators' concurrent edits and comment anchors outside the touched text survive. `move_lines` removes the block (and a blank line that would end up doubled at the seam), inserts it at the target (dropping leading/trailing blank lines of the block next to existing blank lines; `separate` ensures one blank line around it), and re-creates the anchors of threads fully inside the block at the same offsets in the moved text (`setThreadAnchor`); threads only partly inside are reported. File moves (`move`) already re-anchor every thread of the moved files.

**Activity feed** (`activity` table, migration 2). Recorded by the store: project created (`create`, no path), file `create` / `delete` / `rename` (detail `renamed a → b`, `moved …`, `… folder …`), asset `upload` (detail incl. size), `version` (manual), `import` (one event per ZIP import, per-file events muted), `restore` (versionId = restored version), `agent-session`. Derived from Y.Doc observers: text **edits** of any origin except load/restore are aggregated per (actor, file): one row updated in place with `detail: "+N −M chars"` while gaps stay < 5 min (a burst is capped at 1 h), written through every ~1.5 s; bursts resume from SQL after eviction/restart. Websocket-peer tree changes (create/delete, 1 delete + 1 add in one transaction = rename). Thread changes → `comment` events: `commented: “…”`, `suggested a change`, `added a pin`, `replied: “…”`, `resolved a comment`, `reopened a comment`, `accepted a suggestion`, `rejected a suggestion` (path = anchored file). Actor: the server-side `actor` param for store writes; for websocket updates the awareness `user` of the sending connection (null if it has not announced one). Bounded: ≤ 5,000 rows per project (pruned every 200 inserts) and rows older than 90 days (startup + hourly). `ProjectSummary.lastEditor` was already maintained from the same attribution.

**Agent sessions.** Any content write by an identity with `kind: "agent"` (`writeText`, `editText`, `move`, `remove`, `putAsset`, `restoreVersion`, `acceptSuggestion`) when that agent (by name) has made no content change in the project for ≥ 10 min first stores a version `kind: "agent"`, label `Before <agent name>`, author = agent, containing the state **before** the write, and an `agent-session` activity event with `versionId`. Check, snapshot and write run synchronously in one tick, so concurrent writes of one agent produce exactly one baseline; if the write fails the baseline is removed again. Comments by agents do not start sessions. Thinning never deletes agent baselines younger than 7 days (older ones are thinned to one per day like auto snapshots).

**Agent change log** (table `agent_changes`, migration 3). The review UI must show what an agent did, not the diff baseline → current text (that would attribute later human edits to the agent). So every agent write records, at that moment, the difference between the project state right before and right after that single synchronous operation (`agentWrite` in the store: snapshot → write → snapshot, all in one tick, so concurrent human edits can never be included). Covered: `writeText`, `editText`, `replaceLines`, `insertText`, `moveLines` (a delete-hunk in the source, an insert-hunk or `create` in the target), `move` (detected as delete + create of identical content → `move`), `remove`, `putAsset`, `restoreVersion` and accepting suggestions by an agent. Edits become line-based `AgentHunk`s (Myers over lines, adjacent changes merged, 1-based `oldStart`/`newStart`, plus `oldLines`/`newLines` counts and up to 2 `beforeContext`/`afterContext` lines from the new text); no-op writes record nothing. `content` of created/deleted files is kept up to 1 MB (else `truncated`). Each change belongs to the agent's current session (`sessionId` = the `Before <agent>` baseline version id, created first exactly as before). Rows are deleted when their baseline version is thinned/removed (agent baselines are kept ≥ 7 days), capped at 5,000 per session (oldest dropped), deleted with the project; blob hashes they reference (`assetHash`, `previousAssetHash`) are kept by blob GC.

```
GET /api/projects/:id/agent-sessions                         AgentSessionSummary[] newest first:
    { sessionId, baselineVersionId, actor, startedAt, lastChangeAt|null, changeCount,
      files: [{ path, kind: "create"|"delete"|"move"|"edit"|"asset", added, removed }] }   (added/removed = lines)
GET /api/projects/:id/agent-sessions/:sessionId/changes?after=<id>   AgentChange[] in id order (404 unknown session, 400 bad after)
SSE /api/projects/:id/activity/stream   event `activity` with kind "agent-change" (not stored, not in /activity):
    { id: "ac<changeId>", kind: "agent-change", actor, path, versionId: sessionId, detail: "<kind> <path>" }
```

Shared helpers (`collab.ts`): `locateHunk(text, hunk, hintLine?)`, `revertHunk(text, hunk)` (`ok` with `from/to/line` in the original text, or `changed` / `already-reverted` / `ambiguous`), `revertChanges(text, hunksInOrder)` (reverse order, `{text, applied, skipped}`). The web review applies reverts client-side with them; the server's `store.undoAgentChanges(projectId, sessionId, ids | "all", actor)` (used by MCP `list_my_changes` / `undo_my_changes`) uses the same helpers in one transaction and removes reverted rows (partially reverted edits keep only the conflicting hunks).

**Export presets.** `typst compile --help` is parsed once per binary (both the 0.13+ `- value: desc` list and the 0.12 `[possible values: …]` form) to get the supported `--pdf-standard` values, `--no-pdf-tags` and `--pages`. Unknown or unsupported standards → 400 listing what is supported. `tagged` defaults to Typst's default (tagged). Typst cannot tag a page selection (`--pages` implies `--no-pdf-tags`), so `pages` + `tagged=1`, or `pages`/`tagged=0` with ua-1 / a-1a / a-2a / a-3a → 400. Shipped typst 0.14.2 supports 1.4–2.0, a-1b/a/…, a-4/e/f, ua-1.

**Citation lookup.** Only three fixed upstreams (user input is only URL-encoded into their path/query; no redirects followed): Crossref `https://api.crossref.org/works/<doi>`, arXiv `https://export.arxiv.org/api/query?id_list=<id>` (Atom), Open Library `https://openlibrary.org/api/books?bibkeys=ISBN:<isbn>&format=json&jscmd=data`. `10.48550/arXiv.*` DOIs go to arXiv. Generic User-Agent, 8 s timeout, parsed records cached 24 h in `<DATA_DIR>/cite-cache/`. BibTeX: entry type from the Crossref type (article / inproceedings / incollection / book / phdthesis / techreport / misc; arXiv → misc with eprint/archivePrefix/primaryClass/url), HTML stripped + entities decoded, special characters escaped (`\& \% \$ \# \_ \{ \}` …; url/doi verbatim), organisations brace-protected, duplicate authors dropped, key `<family><year><first significant title word>` (ASCII, e.g. `vaswani2017attention`) with `b`, `c`, … appended on collision.

### Web collaboration layer (apps/web `features/{comments,activity,authorship,review}`)

* **Threads in the editor** (`comments/extension.ts`, installed by `buildExtensions`): anchors are resolved with `resolveAnchor` by a per-doc `ThreadIndex` (thread changes rebuild the list; text edits re-resolve only that file's threads, batched per frame) and mapped through local edits in between. Highlights + gutter dots in the author's colour (count when several threads share a line; resolved ones dimmed, hidden unless "show resolved"), pins as inline glyphs, hover cards, click → thread card (`ThreadPopover`). Shortcuts `Alt-M` comment / `Alt-Shift-S` suggest are matched on `KeyboardEvent.code` (macOS Alt+letter types a character), selection mini-bar, context-menu entries, `Alt`-click in the gutters drops a pin. Local thread writes use origin `"threads"` (never tracked by editor undo managers). **Accept** runs `acceptSuggestion(doc, id, origin = <the editor's Y.UndoManager>)` with the `threads` map added to that manager's scope, so Cmd-Z undoes text + status in one step. Threads whose anchored text is gone (or collapsed to empty) are "orphaned" (panel badge, not drawn).
* **File moves**: the server's `store.move` replaces moved Y.Texts, so it calls `captureThreadRanges` before and `retargetThreads` after (same transaction): anchors are re-created at the same offsets in the new text and `anchor.file` follows. Deleting a file orphans its threads.
* **Contract additions in `collab.ts`** (additive): `editThreadMessage`, `deleteThread`, `rejectSuggestion`, `captureThreadRanges`/`retargetThreads`, optional `origin` for `acceptSuggestion`, `getAuthors` + `AuthorInfo`. The server activity observer ignores edited messages (`editedAt` set) when emitting "replied".
* **Activity** (`activity/store.ts`): first page over REST, then SSE upserted by id; on `ready` (every (re)connect) the newest page is refetched to fill gaps; fatal stream errors reconnect with exponential backoff (1 s → 30 s). "Load older" pages with `before=<oldest at>`.
* **Authorship / blame** (`authorship/`): every session registers its clientID lazily, on its first local edit after sync: `Y.PermanentUserData(doc).setUserMapping(doc, clientID, name, { filter: () => false })` (delete sets are *not* recorded, so the `users` map does not grow with every deletion) plus an `authors` entry with the current name/colour (rewritten on rename). Attribution = `ytext.toDelta(Y.snapshot(doc), Y.emptySnapshot, computeYChange)` → runs of live text per clientID, recomputed at most every 350 ms while enabled, decorations built only for the visible ranges. Unmapped clientIDs (human REST writes, template/import content, agent text written before per-agent ids existed) are "Server / agent"; agent writes carry per-agent virtual ids (below). The doc keeps `gc` enabled: only live text is attributed, which needs no deleted content; disabling gc would keep every deleted character forever (unbounded growth on long-lived documents) for a feature (attributing deletions) we do not show. Compaction keeps clientIDs (they are part of the encoded structs), so attribution survives server restarts and reloads.
* **Per-agent virtual client ids (server, `core/agent-clients.ts`)**: every store mutation whose actor has `kind: "agent"` (MCP/REST writes, edits, line tools, moves, deletes, asset metadata, version restore, suggestion accept, thread/comment writes, `undo_my_changes`) runs its single outermost `DocManager.transact` with `doc.clientID` switched to a deterministic per-agent id and restored to the server's id in `finally`. The id is FNV-1a of `projectId \0 agentName \0 salt`, skipping 0, the server id, awareness ids, ids in the store and ids already mapped to someone else. An id already registered for that agent name (PUD mapping plus an `authors` entry with `kind: "agent"`) is reused, so the id survives eviction, restarts and compaction. Each id is registered once, inside the agent's first transaction: `setUserMapping(doc, id, name, { filter: () => false })` and `authors[String(id)] = { id: "agent:<lowercased name without ' (agent)'>", name, icon (robot), color, kind: "agent", at }`. That entry is written once and never rewritten, so the colour stays stable. Human websocket edits, human REST writes, template content (`createProject` passes `serverClient: true`, even when an agent creates the project), ZIP import and human version restores keep the server id ("Server / agent"). Old text written before this change stays "Server / agent". Deletions are not attributed. Text an agent *re-inserts* (moving a whole file, `move_lines` targets, restoring a version, `undo_my_changes` re-inserting deleted text) is new Yjs content, so it is attributed to that agent. agent_changes/sessions and the activity observer are unchanged (the actor, not the clientID, drives them).
* **Review mode** (`review/`): built **only from the agent change log** (`/agent-sessions`, `/agent-sessions/:id/changes?after=`), never from baseline → current, so edits by people never appear and are never reverted. The SSE-only `agent-change` event bumps a pulse in the activity store (it is not added to the feed); sessions and the open session's log refetch on it (`after=` the last id). Changes are grouped per file, followed through moves; +/− counts come from the agent's hunks. Each hunk is shown with live context and a state from `revertHunk` against the live text, simulated newest-first: *revertable*, *superseded* (the agent rewrote it later), *already reverted*, *ambiguous* or *changed since* (a person edited inside it: no automatic revert, "Jump to file"). Hunk / file / "Revert all" reverts run newest-first in one transaction per file with origin `"review-revert"` (undoable from the drawer), and replace only the differing region so surrounding text keeps its Yjs identity (authorship, comment anchors). Created files are deleted only when unchanged since (otherwise the user is asked), deleted files are restored from the logged `content`, moves are moved back when the old path is free, assets restore / delete by hash. The header chip uses the session's `changeCount`; "Mark reviewed" writes the baseline id into `meta.reviewedSessions`.

* Missing blobs (bucket wiped / object lost while metadata survives): workspace sync skips the file (one warning per blob per minute, no repeated S3 reads for 30 s, re-upload repairs immediately) so compile/LSP keep working and Typst reports its normal "file not found"; `TreeEntry.missing: true` marks such assets (from a 10 s cached S3 listing; `ProjectStore.missingAssets?()`); `GET .../assets/*` answers 404 `asset_blob_missing` ("Asset content is missing from storage; re-upload it."); compile results get a synthetic error `Asset "<path>" is missing from storage — re-upload it` (at the referencing location) when an error mentions the missing path; blob GC proceeds batch-wise and tolerates failures; version snapshots/restore only touch metadata and are unaffected.
* Compose project names: production `typst-collab` (`name:` in `docker-compose.yml`), dev stack `typst-collab-dev` (`docker-compose.dev.yml` + `-p` in `scripts/dev.sh`), each with its own volumes.

## Writing tools (web: `features/{math,paste,tables,bibliography,structure}`)

* **Math & symbol palette** (`math/`): `data/symbols.gen.ts` is generated by `data/genSymbols.ts` from typst/codex v0.2.0 (the `sym`/`emoji` tables of Typst 0.14) plus LaTeX aliases from tex2typst; `catalog.ts` adds structures/accents/styles and matrix/cases builders. `catalog.test.ts` compiles every entry (math and markup forms) and checks each character with `.tools/typst`. Insertion: just the symbol inside math, `$…$` / `#sym.…` / `#emoji.…` outside. Recent + favourites in localStorage. `:shortcode` completion (and `sym.`/`emoji.` with glyphs while tinymist is down) in `completion.ts`.
* **Snippet previews**: `PreviewEngine.compileSnippet(source)` → worker message `snippet` compiles a standalone document to vector without touching the incremental preview; `math/snippetPreview.ts` renders it to SVG with the shared renderer (LRU of 120 data URLs, debounced hook). Without a mounted preview it starts one compile worker on demand (default fonts only, stopped after 60 s idle).
* **LaTeX → Typst** (`math/latex.ts`): the one converter (lazy `tex2typst` chunk) for the paste chip, "Convert selection from LaTeX" (palette + context menu) and the equation dialog. Corpus test: 44 formulas, all compile.
* **Smart paste** (`paste/`): rich HTML (Word/Docs/web) converts immediately with an Undo / Plain text chip; LaTeX, Markdown and spreadsheet/CSV data paste raw and a chip offers the conversion (Enter / Esc, auto-dismiss). Either way one undo step (`undoManagerOf(ytext)` from `CodeEditor.tsx`). Typst/code pastes are never altered; only `.typ` files.
* Static files (`core/static.ts`, `core/send-file.ts`): weak ETag + 304 (list/`*`/weak aware), `Accept-Ranges`, `Vary: Accept-Encoding`, exact `Content-Length`. `scripts/precompress-dist.ts` (run by the Dockerfile `web-build` stage) writes `<file>.br` (brotli q11) next to every compressible dist file; `Accept-Encoding: br` is answered from that sidecar (the 28 MB wasm: 7.1 MB) as long as it is not older than its source, otherwise (development, or no sidecar) variants are compressed off the event loop with a capped job count and cached in memory by ETag, gzip first for big files. Range responses and big bodies are streamed in 128 KiB slices (no whole-file buffers). A `Range` request is always answered with identity bytes. Cache-Control: `/assets/*` immutable (hashed, incl. wasm and `.dic`/`.aff`), `/typst-fonts/*` one week, `index.html` no-cache. `/api/fonts/files/:file` uses the same path (immutable, weak ETag).

## Mobile layout (web: `styles/mobile.css`, `ui/sheet.ts`, `features/workspace/MobileTabs.tsx`, `lib/viewport.ts`)

* **Three classes of screen.** *Phones* (`PHONE_QUERY` in `lib/useMedia.ts`: `max-width: 640px`, or `max-height: 500px` with a coarse pointer = landscape phones) get a purpose-built layout. *Small tablets* (up to 900 px) keep the narrow desktop layout (Edit / Preview switch, drawer sidebar) with larger touch targets. Desktops and tablets in landscape are unchanged; `mobile.css` only has phone / `pointer: coarse` rules.
* **Viewport.** `viewport-fit=cover` and `interactive-widget=resizes-content`; the page is `100dvh`; `env(safe-area-inset-*)` pads the top bar, the bottom bar and the sheets. `initViewport()` mirrors `visualViewport` into `--vvh` / `--vvt` / `--kb` and sets `html[data-kb="open"]` while the on-screen keyboard is up: on iOS `#root` then follows the visible area, the tab bar hides and the formatting toolbar sits right above the keys. Inputs are 16 px on coarse pointers (no iOS zoom), `overscroll-behavior: contain` keeps scrolling the editor or the preview from pulling the page, and small icon buttons get a 44 px hit area through a `::after`.
* **Phone workspace.** `Workspace` renders one full-screen view at a time: *Files* (the sidebar, full width), *Editor*, *Preview*, chosen with the bottom tab bar (`MobileTabs`); *More* opens a sheet with Outline, Search, Comments, Bibliography, Problems and the command palette. Leaving the editor pushes a history entry (`useMobileViews`), so the Android back button and the iOS swipe-back return to the editor. `PhoneTopBar` keeps the project name, the connection dot, a few avatars and one overflow sheet (Versions, Activity, Agents, Share, Export, Editor settings, Theme, Account). The formatting toolbar is one scrolling row at the bottom of the editor, find docks above it, the status bar shrinks to problems, saved state and word count, wrap stays on, the editor text is at least 16 px, Vim is hidden. Landscape phones drop the status bar and shrink every bar.
* **Sheets.** On phones every `Dialog`, `Popover`, `Menu` and `ContextMenu` becomes a bottom sheet (`.is-sheet` / `.popover--sheet`): grab handle, swipe down to dismiss (`useSheetDrag`), `max-height` of the visible viewport with an inner scroll, safe-area padding, sticky footer, and one history entry while open (`useSheetHistory`, so back closes the sheet). The command palette is full screen. A popover that must stay anchored can opt out with the class `keep-popover`. Sheets do not close on the resize the keyboard causes.
* **Touch input.** Tooltips and hover cards were already mouse-only; `useLongPress` opens the file-tree and tab menus (iOS sends no `contextmenu`); the preview zooms with two fingers (existing) and toggles fit-width on double tap; presentations swipe left / right and tap the left third to go back.
* **Lists and forms.** Home becomes touch rows with a floating "New project" button; admin tables turn into cards (`useStackedTables` copies each column header into `data-label`, the CSS shows "label: value"); the account page and the sign-in screens are a single column. A grid track of `minmax(0, 1fr)` keeps wide content from widening the page.
* **PWA.** Manifest with PNG icons (192, 512, maskable), `apple-touch-icon`, `apple-mobile-web-app-*` tags and light / dark `theme-color`.
* **Phones and the network.** The compiler is not warmed on `saveData` or a 2g connection (the workspace shows the download's progress instead), and the preview caps the canvas scale at 2 on coarse pointers.
* **Checked with** standalone Playwright (iPhone 14, Pixel 7, 360x640, 844x390, iPad Mini, light and dark) and WebKit (iPhone 14). **Not done:** a real iOS keyboard (simulated through the `--vvh` variables), hover-card content on long press, swipe between views, and the PWA install flow on a device.
