# typst-collab — Auth, accounts and sharing (design contract)

Status: **proposal, not implemented.** Lives on branch `feat/auth`. This document is the contract between the server and web work, like `ARCHITECTURE.md`. Decisions marked **[decided]** come from the owner; the rest are recommendations to be confirmed before coding.

## 1. Goals and non-goals

Goals: a private service that is no longer limited to a LAN. Accounts, roles, invite links, share links for guests (view / comment / edit), quotas, an admin area, per-user MCP tokens, and basic hardening for an internet-reachable deployment.

Non-goals: public sign-up service, SMTP/email of any kind **[decided]**, SSO/OAuth (later), E2E encryption **[decided: no]**, billing.

**E2E encryption is out of scope by design:** the server must read plaintext to compile (typst CLI), run tinymist, serve click-to-source mapping, run MCP tools, build activity/agent logs and materialise workspaces. Instead: TLS (terminated by the proxy/Tailscale), argon2id password hashes, hashed session/share/API tokens, optional encryption at rest (encrypted volumes or S3 SSE), and project ZIP export.

## 2. Modes **[decided]**

`AUTH_MODE=accounts|none`, **default `accounts`**.

* `none`: behaves like today. No login UI, every request is a synthetic principal with full (admin) rights, identity stays random per browser, MCP is open with `X-Collab-Name`, no quotas, no share-link/members UI. Startup prints **one quiet info line** (not a banner): `AUTH_MODE=none: no authentication; anyone who can reach this server can read and edit every project.`
* `accounts`: everything in this document.

Everything account-related must be disablable with this one variable. A single `authorize()` function is the only place that knows about modes (see §6); in `none` mode it returns "allow".

Switching modes is safe: in `none` mode `owner_id` stays NULL; the first start in `accounts` mode runs the bootstrap (§3) which assigns all ownerless projects to the admin. Switching back to `none` hides but does not delete users, shares or tokens.

`GET /api/auth/config` (public) returns `{ mode, registration, setupRequired, guestEditLinks, version }` so the SPA adapts before login.

## 3. Bootstrap and the default admin **[decided: default credentials are required]**

* First start in `accounts` mode with no users: create `admin` / `admin` with `must_change_password = true`. Overridable with `ADMIN_USERNAME` and `ADMIN_PASSWORD` (if `ADMIN_PASSWORD` is set the flag is off). Never re-created or re-reset on later starts.
* Mitigation for the known default (an exposed fresh instance is otherwise a hole): while the admin still has `must_change_password`, the instance is in **setup state**: the only allowed API calls are login, `change-password`, logout and `auth/config`; registration, share links, MCP tokens and all project routes return 403 `setup_required`. The SPA shows a forced "Choose a new password" screen after the first login. Login rate limits apply (§10).
* The same bootstrap assigns every pre-existing project (`owner_id IS NULL`) to the admin.
* Moving an old project to your own account: admin uses **Transfer ownership** (one row update; keeps versions, comments, authorship, agent sessions). Clone-via-share remains a separate feature for guests/users (§8).
* Lockout recovery without email: `docker compose exec app bun run admin reset-password <username>` prints a one-time temporary password (sets `must_change_password`).

## 4. Data model (SQLite, migration 4+)

```
users(id, username UNIQUE NOCASE, display_name, password_hash, role 'admin'|'user', disabled, must_change_password,
      icon, color, storage_quota_bytes NULL, max_projects NULL, created_at, last_login_at)
sessions(id_hash PK, user_id NULL, guest_link_id NULL, guest_name NULL, created_at, last_seen_at, expires_at, ip, user_agent)
projects(+ owner_id NULL REFERENCES users)
project_members(project_id, user_id, role 'editor'|'commenter'|'viewer', added_by, created_at)      -- owner is projects.owner_id
share_links(id, project_id, token_hash UNIQUE, role 'viewer'|'commenter'|'editor', label, require_account, allow_clone,
            expires_at NULL, revoked_at NULL, max_uses NULL, use_count, created_by, created_at)
invites(id, token_hash UNIQUE, created_by, kind 'user'|'admin', expires_at, used_by NULL, used_at NULL, note,
        project_id NULL, project_role NULL)           -- optional: invite straight into a project
api_tokens(id, user_id, token_hash UNIQUE, label, scope 'read'|'write', project_id NULL, created_at, last_used_at, revoked_at)
settings(key PK, value JSON)                          -- registration mode, default quotas, limits, guest policy, SHOW_IPS
project_usage(project_id PK, asset_bytes, text_bytes, version_bytes, updated_at)
audit_log(id, at, actor_user_id NULL, actor_ip, kind, target, detail JSON)   -- 90 days
login_attempts(key PK, count, first_at, locked_until)
```

* Tokens (session, share, invite, API) are 32 random bytes, base64url, **stored only as SHA-256 hashes**; shown once.
* Passwords: argon2id via `Bun.password` (memory 19 MiB+, t≥2), min length 10, no composition rules, a small common-password denylist.
* Yjs documents and S3 layout are **unchanged**.

## 5. Roles and permissions

Instance role: `admin` | `user`. Project role (strongest of: owner, membership, share link): `owner` > `editor` > `commenter` > `viewer`.

| Action | viewer | commenter | editor | owner | admin |
|---|---|---|---|---|---|
| open project, read files/assets, preview, versions list, activity | ✓ | ✓ | ✓ | ✓ | ✓ |
| export PDF/PNG/ZIP | ✓ | ✓ | ✓ | ✓ | ✓ |
| comment, reply, resolve own threads | – | ✓ | ✓ | ✓ | ✓ |
| suggest edits (as suggestion threads) | – | ✓ | ✓ | ✓ | ✓ |
| edit text, upload/move/delete assets, restore versions, create versions | – | – | ✓ | ✓ | ✓ |
| use MCP (with own token) | per token scope + role | | | | |
| manage members/share links, rename, change main file | – | – | – | ✓ | ✓ |
| delete project, transfer ownership | – | – | – | ✓ | ✓ |
| clone ("Copy to my account") | if link/project allows clone | | | ✓ | ✓ |

* Guests (share-link sessions) get exactly the link's role and never exceed it. **Edit links for guests are allowed [decided]**, controlled by the admin setting `guest_edit_links` (default true, env `ALLOW_GUEST_EDIT_LINKS`).
* Resolving threads: commenters can resolve threads they started; editors/owners any.

## 6. Enforcement: one `authorize()` and every surface

`authorize(principal, action, resource)` is the single decision point; `principal = { kind: 'user'|'guest'|'token'|'anonymous-none', userId?, role?, linkId?, name, ip }`. Every route/handler calls it; a test enumerates routes to prove none is unguarded.

Surfaces that must check access: REST (projects, tree, files, assets, versions, activity, agent-sessions, export, compile, check, pages, blobs-by-hash, fonts, packages, cite), `/ws/yjs`, `/ws/lsp`, the activity SSE, `/mcp`, and static SPA (public). `/api/health` and `/api/auth/config` are public and minimal.

* **Yjs socket (the hard one).** Authenticate from the session cookie on upgrade, check **Origin** against `ALLOWED_ORIGINS`/`PUBLIC_URL`. For `viewer` and `commenter` connections the server **drops client→server sync step 2 and update messages** (reads and awareness still work) and tells the client via a custom message so the UI shows "view only". The web app also sets the editor read-only from `GET /api/projects/:id/access`, but the server drop is the real enforcement. Commenters can't have partial write access to one Y.Doc, so their comments/suggestions go through REST endpoints calling the existing server-side thread methods (actor = principal). Editors write threads directly as today.
* **Blob-by-hash and assets:** a hash is only served if it is referenced by that project (current assets or any retained version).
* **LSP socket:** allowed for any role with access; per-user connection cap (§10).
* **Identity is server-stamped:** awareness `user` (name, icon, color, userId, kind, ip) is rewritten from the principal (extends the existing IP stamping). The `authors` map and `PermanentUserData` are written by clients and stay forgeable by editors; this is accepted within the "editors are trusted collaborators" model and documented. Author ids become `u:<userId>`, guests `g:<linkId>:<name>`, agents `agent:<userId>:<name>`; legacy `h:<random>` ids keep rendering as before.
* **Quotas, limits and rate limits** are checked in the same layer (§10).

## 7. Sessions and cookies

* Server-side sessions in SQLite; **not JWTs**. Cookie `__Host-tc_session` (HttpOnly, Secure, SameSite=Lax, Path=/) when served over https; plain `tc_session` otherwise (`COOKIE_SECURE=auto|true|false`, `auto` by `X-Forwarded-Proto`/`PUBLIC_URL`).
* 30 days sliding, 7 days idle for guests; max 10 sessions per user. Logout, "log out everywhere", admin "revoke sessions".
* CSRF: SameSite=Lax plus mandatory `Origin` check on all mutating REST requests (and a required `X-Requested-With: typst-collab` header on the SPA's calls). CORS defaults to same-origin; `ALLOWED_ORIGINS` for exceptions.
* `TRUST_PROXY=<hops>` controls how `X-Forwarded-For` is trusted; default `1` in the compose files behind a proxy/Tailscale, `0` for a bare container.

## 8. Sharing, invites, clone, transfer

* **Share links**: `/s/<token>`. Fields: role (viewer/commenter/editor), expiry presets (1 h, 1 d, 7 d, 30 d, never), `require_account`, `allow_clone`, label, optional max uses; revoke any time; list with use counts and last used. A link opens a guest session (asks for a display name; random icon/colour) and redirects to the project; with `require_account` it sends the visitor through login/register first. Resolving is rate limited per IP. A project has at most `MAX_LINKS_PER_PROJECT` (default 20) active links.
* **Members**: add existing users by username with a role; owners see and manage them. **Invites** (account creation without SMTP): an admin (and users if `registration=invite` and `USERS_CAN_INVITE`) creates an invite link `/invite/<token>` (expiry, optional project + role); registering via it creates the account (and the project membership).
* **Registration mode** (admin setting, env default `REGISTRATION=closed|invite|open`, default `closed`).
* **Clone**: "Copy to my account" creates a new project owned by the caller (files, assets; versions/comments/authorship are not copied) and counts against their quota. Allowed if the link/project has `allow_clone`, or the caller is the owner/admin.
* **Transfer ownership**: owner or admin to any user; previous owner may stay as editor.
* **Passwords without SMTP**: users cannot self-reset. Admin issues a one-time reset link or a temporary password (forces change). CLI recovery in §3.

## 9. MCP

* `Authorization: Bearer tcp_<token>`; tokens created in account settings (label, scope read|write, optional project restriction), shown once, revocable. The token's owner and role limit what the agent can do; read-only tokens can't call mutating tools.
* The agent's display name comes from the token label (not forgeable headers). `X-Collab-Name` is only honoured in `none` mode. Agent authorship ids become `agent:<userId>:<name>`, agent sessions and the change log record the owner.
* The Connect-AI-agent dialog generates a ready-to-use config with a freshly created token.

## 10. Limits and quotas **[decided: needed]**

Charged to the **project owner**. Defaults from env/settings, per-user overrides by admin; `0` = unlimited.

| Limit | Default | Env |
|---|---|---|
| user storage (all owned projects: unique blobs + text + versions) **[decided]** | 1 GiB | `DEFAULT_USER_STORAGE_MB` (1024) |
| projects per user **[decided]** | unlimited | `DEFAULT_USER_MAX_PROJECTS` (0) |
| project size **[decided]** | unlimited | `MAX_PROJECT_MB` (0) |
| single upload **[decided]** | 100 MiB | `MAX_UPLOAD_MB` |
| files per project (text files + assets; folders and `@preview` packages don't count) **[decided]** | 500 | `MAX_FILES_PER_PROJECT` (0 = unlimited) |
| text file size | 2 MiB | existing |
| live-document (Yjs) size per project | 64 MiB | `MAX_DOC_MB` |
| concurrent compiles per user | 2 | `MAX_COMPILES_PER_USER` |
| LSP connections per user | 4 | `MAX_LSP_PER_USER` |
| websocket connections per IP | 40 | `MAX_WS_PER_IP` |

* Accounting: `project_usage` is maintained incrementally (asset bytes counted once per unique hash per project, text bytes, version snapshot bytes) with a nightly recompute; owner usage = sum. Auto snapshots are thinned as today; manual ones count.
* The 500-file limit mainly protects the server (every file is materialised on disk for the compiler and tinymist, and kept in the live document). Projects that already exceed it are grandfathered: nothing is deleted, they just can't add files until they are under the limit. It applies to everyone except admins in `accounts` mode, and not at all in `none` mode (existing behaviour).
* Enforcement: create project, upload, ZIP import (**streamed**: enforce real decompressed bytes, file count, nesting, path rules, not declared sizes), clone, version create, asset-by-URL fetch. The only quota that matters by default is the **owner's total storage (1 GiB)**; per-project size and project count are unlimited unless an admin sets them. Text edits are never blocked mid-keystroke: at 100 % of the owner's storage the owner's projects turn **soft-locked for uploads, imports, clones and new projects**; text edits continue until 110 %, then reject with a clear banner. Admins and `none` mode are not limited. Compile output is not stored.
* Rate limits (in-memory with DB-backed lockout): login 10 / 15 min per IP+username then exponential lockout; share-link resolve 30 / min per IP; invite/register 10 / hour per IP; general API burst limit per principal.

## 11. Hardening for internet exposure (changes from the LAN assumptions)

* CORS: same-origin by default; **Origin check on WebSocket upgrades**.
* `upload_asset` URL fetch: block private/loopback/link-local/metadata ranges and re-check redirects and resolved IPs (`ALLOW_PRIVATE_FETCH`, default false in `accounts`, true in `none`).
* Package proxy, cite proxy, fonts API and exports require a principal in `accounts` mode; package/cite caches are shared but not user-visible.
* Security headers: CSP (`default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self' wss:; img-src 'self' data: blob:`; style-src with the nonce/hash the build needs), `X-Content-Type-Options`, `Referrer-Policy: same-origin`, `frame-ancestors 'none'`, HSTS when https.
* IPs are visible to everyone **[decided]** (setting `SHOW_IPS=everyone|admins|none`, default `everyone`; guests' too).
* Audit log (login success/failure, password changes, role/quota changes, share link create/revoke/use, token create/revoke, admin actions, ownership transfers), visible to admins, 90 days.
* Uploaded SVG and HTML-ish assets are served with `Content-Disposition`/CSP sandbox so they can't run script in the app origin.

## 12. Web app

* Routes: `/login`, `/setup` (forced password change), `/invite/:token`, `/s/:token` (guest entry), `/account` (profile, password, sessions, API tokens, usage meter), `/admin` (users, invites, settings, projects, audit), existing `/` (tabs: **My projects**, **Shared with me**) and `/p/:id`.
* In `none` mode none of the above appears and the app is identical to today.
* Profile (display name, icon, colour) moves from localStorage to the account; guests keep a link-scoped name. Existing live-colour/stable-id logic keys on `u:<id>`.
* Project **Share** dialog: members, links (role, expiry, require account, allow clone, copy, revoke, usage), ownership transfer. Role-aware UI: viewers get a read-only editor and a "View only" chip; commenters get comment/suggest only; hidden/disabled controls explain why (tooltip).
* 401/403 handling: expired session → login with return URL; project no longer shared → friendly screen.
* Admin area: users (create, disable, role, quota overrides, issue reset link/temp password, usage), registration mode and defaults, all projects (owner, size, last active, transfer/delete), sessions, audit log.

## 13. Testing

* The existing server and web suites run unchanged in `AUTH_MODE=none`; a second run uses `accounts` with a helper that logs in as admin.
* A table-driven authorization matrix: every route and both websockets × {anonymous, viewer, commenter, editor, owner, other user, admin, guest per role, expired/revoked link, disabled user, setup state}. A test enumerates registered routes and fails on any without a guard. IDOR tests on project ids, blob hashes, thread ids and token ids.
* Yjs: viewer/commenter write attempts are dropped and the doc is unchanged; awareness spoofing is overwritten.
* Quotas and limits (including ZIP bombs, soft lock at 100 %, hard stop at 110 %), rate limits and lockout, token hashing (no plaintext at rest), cookie flags, CSRF/Origin, CSP headers, audit entries.
* Playwright: first login with forced password change, invite and register, share an edit link and collaborate as a guest, viewer read-only, commenter flow, transfer ownership, quota banner, MCP with a token.

## 14. Implementation plan (sequential: auth touches every route)

* **P0** plumbing: `principal`, `authorize()`, config/modes, `AUTH_MODE=none` pass-through, route inventory test. No behaviour change.
* **P1** accounts core: tables, bootstrap admin + setup state, login/logout/sessions, ownership + migration, REST/WS/SSE/assets/exports authorization, read-only Yjs enforcement, security headers, CORS/Origin, audit log, tests.
* **P2** sharing: members, share links, guest sessions, invites, clone, transfer; tests.
* **P3** quotas, usage accounting, rate limits, streamed ZIP import, doc-size cap, SSRF hardening; tests.
* **P4** MCP tokens and agent attribution; Connect dialog.
* **P5** web: auth screens, account, admin, share dialog, role-aware UI, `none` mode parity.
* **P6** e2e suite, Docker/compose/Coolify/Tailscale env docs (`AUTH_MODE`, `ADMIN_*`, `REGISTRATION`, `TRUST_PROXY`, limits), README, screenshots.

Each phase ends with passing tests and a commit on `feat/auth`; merge to `main` after P6 (or earlier behind `AUTH_MODE=none`).

## 15. Remaining decisions (defaults proposed)

1. Default admin `admin` / `admin` with the setup-state lockdown above (override with env).
2. `REGISTRATION` default `closed`; invites by admins only unless `USERS_CAN_INVITE=true`.
3. Auth cookie lifetime 30 days sliding.
4. Version snapshots count toward the owner's storage (manual ones; auto ones counted but thinned). Quotas are intentionally simple: 1 GiB per user, everything else unlimited by default **[decided]**.
5. Guests cannot clone unless the link says so; guests can never use MCP or export if the admin disables it (`GUEST_EXPORT`, default on).
