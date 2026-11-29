# typst-collab — Auth, accounts and sharing (design contract)

Status: **P0 - P4 implemented** (server: config, `authorize()`, accounts, sessions, ownership, member roles, Yjs read-only, hardening, admin user API/CLI; P2: share links, guest sessions, invites and registration, clone, user lookup, admin settings); P4 adds MCP API tokens and per-owner agent attribution; P5-P6 are still proposals; P3 added quotas, usage accounting, limits, zip/SSRF hardening, rate limits and the audit API. Lives on branch `feat/auth`. Deviations from the original text are marked **[deviation]** in the text and listed in section 16; exact request/response shapes are in the **API appendix** (section 17). This document is the contract between the server and web work, like `ARCHITECTURE.md`. Decisions marked **[decided]** come from the owner; the rest are recommendations to be confirmed before coding.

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

## 9. MCP **[implemented in P4: see section 16 and the API appendix]**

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

### 12.1 Implemented in the web app (slice 1: accounts core)

Code: `apps/web/src/lib/auth.ts` (store, boot, login/logout, 401 handling), `apps/web/src/features/auth/*` (screens, access store, admin), plus small gates in the workspace.

* **Mode and boot.** `bootAuth()` asks `GET /api/auth/config` once. A 404 means `none`; a network failure or 5xx shows a retry screen (never the login page, never a silent `none`). The default store state is `none`, so everything that renders without a boot (and every existing test) behaves as before. In `none` mode `/login`, `/setup`, `/account`, `/admin` redirect home and no chip, tab or menu appears (verified against a `none` server).
* **Sign-in and sign-out are full page loads** (`location.assign`): memoised lookups, the warm compiler worker and the identity store must not survive across a session boundary. The compiler is only warmed once a session exists. Return URLs are accepted only as same-origin paths (`safeNext`).
* **Screens.** `/login` (same message for unknown user, wrong password, disabled; lockout and rate limit with a countdown from `retryAfterSec`), `/setup` (forced: explains the default-admin reason or the admin-reset reason; strength hint; min 10; the server's `weak_password` reasons in words), `/account` (profile, change password, sessions with revoke and "sign out everywhere"), `/admin/users` (create with optional password, one-time temporary password dialog that lives in component state only, enable/disable, role, reset password, delete with transfer-to). Invites, Projects, Settings and Audit are listed as "soon" in the admin nav and only admins see the nav; non-admins get the plain 404.
* **Session expiry.** `request()`, the upload XHR, the export/cite/activity/review fetches, the font pack and the compile worker (asset fetches) all report 401/403 to `authEvents`; a 401 `unauthenticated` goes to `/login?next=…&reason=expired`, `setup_required`/`password_change_required` to `/setup`. `invalid_credentials` is never an expiry. An asset refused with 401/403 is not shown as "missing from storage". The Yjs socket's 4401/4403/4404 closes stop reconnecting (y-websocket's default) and show a "session ended / no access" screen.
* **Identity.** In accounts mode the account is the identity (`applyAccountIdentity`): name, icon, colour from `/api/auth/me`, author id `u:<userId>`, nothing written to `typst-collab:identity`. The identity popover becomes the account menu. Awareness identity is server-stamped, so editing is not offered (see gaps).
* **Home.** Tabs "My projects", "Shared with me" and, for admins, "All projects"; role chip and "by <owner>" on rows; rename/delete only offered to owners/admins.
* **Role-aware workspace.** `GET /api/projects/:id/access` is loaded before the workspace opens (404/403 → "Project not found, or no access"). Viewer/commenter: the editor is read-only (a compartment from the access store plus a transaction guard that stops and explains any local text change), formatting toolbar hidden, file/folder/upload/rename/delete/version restore refused with a "View only" notice, header chip "View only" / "Comment only". Commenter: comments, replies and resolve go through the REST thread endpoints (§17); accept/reject/edit/delete are hidden. The socket's `read-only:<role>` message (y-protocols auth) turns an editor read-only mid-session, shows a banner and keeps the local document so nothing typed is discarded. The author registry no longer writes the document when read-only.
* **IPs.** Rows are hidden when the server does not send an address (`SHOW_IPS`); the account page and menu honour `showIps` from the config.
* **MCP dialog.** In accounts mode it explains that agents need a personal token (tokens come later) instead of showing the open-endpoint snippet.
* **Dev.** `VITE_API_TARGET` (or `TYPST_COLLAB_BACKEND`) points the Vite proxy at another backend, e.g. an accounts-mode server on its own port, data dir and S3 bucket.

**API gaps hit (for the server):**
1. No profile update: `PATCH /api/auth/me` `{ displayName?, icon?, color? }` (name/icon/colour are read-only in the web app until it exists; awareness is stamped from the account, so a local override would not reach other people).
2. Commenters cannot edit or delete their own comment/reply over REST (the web app hides those actions for them): `PATCH .../threads/:tid/messages/:mid`, `DELETE .../threads/:tid` for the thread's author.
3. No way for an admin to list or revoke another user's sessions.
4. The activity SSE cannot tell the client its session ended (EventSource exposes no status): a closed stream with a 401 should be signalled, or the page learns it only from its next REST call.
5. Awareness `userId`/`ip` are assumed (the card hides the IP row when absent); not exercised against `SHOW_IPS=none` in the browser yet.

**Known limitations:** read-only is enforced in the editor text and the file/version/comment surfaces named above; other writers of the shared document (spelling dictionary, word-count exclusions, bibliography and structure edits that go through the editor are covered by the transaction guard, the rest write `meta`/arrays directly) are not individually disabled and rely on the server dropping them. Switching accounts in one browser needs a reload (it does one). Quotas and tokens have no UI yet (share links, invites and guests: see 12.2).

*Slice 2 closed gaps 1 to 4 above (profile PATCH, comment edit/delete, admin sessions, `session-ended` on the activity stream); see 12.2.*

### 12.2 Implemented in the web app (slice 2: sharing, guests, invites, profile)

Code: `features/auth/{ShareDialog,share,shareEntry,GuestEntryPage,GuestMenu,InvitePage,RegisterPage,RegisterForm,register,ProfileEditor,AdminInvites,AdminSettings,UserSessionsDialog,ownership}`, `lib/auth.ts` (guest state, `publicRequest`, `registerAccount`, `updateProfile`, `refreshConfig`), the comment actions and the activity store. All of it is invisible in `none` mode (verified against a `none` server: no Share button, no guest chip, no About group, `/s/…`, `/invite/…`, `/register`, `/admin/…` go home).

* **Share dialog** (header button and the home row menu; owners and admins only). *People*: add by username with a debounced `GET /api/users/lookup` combobox (or an exact username), role per member, "Can copy" (`allowClone`), remove with confirm. *Links*: list (label, role, status, expiry in words, uses and "n here now", who made it), create (role, expiry preset, optional label, use limit, "Require an account", "Allow copying"), revoke (confirm; says how many people are in through it) and delete. `expires` is always sent explicitly, because omitting it means 7 days on the server. An editor link for anonymous guests is disabled in the picker while `guestEditLinks` is off (it stays available together with "Require an account"). The address of a new link is shown once in a read-only box with Copy; it lives in component state only, is gone after "Got it" and is never stored anywhere.
* **Guest entry `/s/:token`.** `POST /api/shares/resolve` (no side effects), then a card with the project name, role, file count and what the link allows. Not signed in and the link does not need an account: optional name, "Continue as guest" (`POST /api/shares/:token/join`, then a full page load into `/p/<id>`); "Sign in" and (registration `open`) "Create an account" return to the link. A link with `requireAccount` sends the visitor to sign in first. A signed-in visitor joins with the account (membership) and may "Copy to my account" when the link allows it (`?copy=1` from the guest menu). Dead links say so: unknown (404), revoked, expired, used up (410 `details.reason`), rate limit, a server still in setup. Public pages use `publicRequest`, which never feeds the central 401/403 handler.
* **Guest chrome.** `GET /api/auth/me` returns `GuestMe`; `useAuth.guest` (never together with `me`) feeds the identity (`g:<linkId>:<name>` author id, session id). `Gate` shows a guest only their project (everything else redirects to it). Header: a "Guest" chip next to the role chip, no Agents button, no Share button, the logo does not link to the project list, Export only while `guestExport`. The guest's avatar opens a menu with the profile editor, what the link allows, "Copy to my account" (only when `allowClone`), "Sign in" and "Leave". Presence cards, comments and the thread list show a "guest" badge.
* **Link ended while open.** The socket's 4401/4404 close reason, the activity SSE `session-ended` event and any 401 for a guest all end in one friendly screen (revoked: "This link was turned off", expired, access lost) instead of a sign-in redirect; accounts keep the old "session ended / no access" screens. Verified: revoking a link from the owner's dialog puts the guest on that screen within seconds.
* **Invites and registration.** `/invite/:token` looks the invite up (who invited you, the project and role it carries, a note, its expiry; invalid reasons in words) and creates the account with a strength meter (username 3 to 32 `[a-z0-9._-]`, lower-cased before sending), then does a full load into the invited project. `/register` exists only while `registration=open` (otherwise a "closed" notice) and the login page links to it only then. `/admin/invites` (admins: everyone's, others: their own, also embedded on `/account` when `usersCanInvite`) lists status, creator and expiry and creates invites (kind, optional project and role, note, expiry); the invite address is shown once like a link's. Creating is disabled while registration is `closed`.
* **Profile.** `/account` and the guest menu edit name (commit on Enter/blur), avatar and colour through `PATCH /api/auth/me`, presets only (the shared `AVATAR_ICONS` and `IDENTITY_COLORS`; no upload, no free colour, no robot). The store, the identity, awareness and the authors-map entry follow at once; a guest's author id changes with the name.
* **Comments.** In accounts mode edit/delete of a message and delete of a thread go over REST for every role (`PATCH/DELETE .../threads/:tid/messages/:mid`, `DELETE .../threads/:tid`). "Mine" is decided by author id (account) or session id (guest), never by name (`none` keeps the name comparison). Comments written straight into the Y.Doc carry `authorId` (and `guest`/`sessionId`) so they stay editable over REST. Message delete (own, or any for owners/admins; the first message of a comment takes the thread with it, with a confirm saying so), thread delete (your own while nobody else replied, or owners/admins), "edited" marker, "guest" badge. Owners cannot edit other people's text (no pencil), the server agrees (403).
* **Admin.** Invites and Settings are live in the admin nav (Projects and Audit stay "soon"). Settings: registration (closed, by invite, open), users can invite, editor links without an account, guests can export; each saves at once, rolls back on failure and refreshes the app-wide config (`refreshConfig`). The per-link cap is shown read-only. Users has "Sessions…" per user (view, sign one out, sign out everywhere).
* **About dialog.** A "Sharing and accounts" group (roles, share links, guests, invites, copy to my account, administration) with illustrations, shown only when the server runs with accounts.
* **Tests.** 508 web tests (new: link request shaping and labels, entry-page state machine, invite page and registration rules, profile editor presets, admin settings, ownership, guest boot and end reasons, REST routing of comment edits, `Gate` for guests). Standalone Playwright flows on an accounts server (38 steps: share dialog, editor/viewer/commenter guests, revoke, invite and register, copy to my account, profile, registration toggle, admin sessions; 10 steps for comment edit/delete; 22 steps for the People tab, comments written into the document by an account editor and by an editor-link guest then edited and deleted over REST, the guest's cursor and authorship on the owner's screen, and the `/account` invites panel) and screenshots in light/dark at 1280 and 768.

**API gaps hit (for the server):**
1. The token of an existing link is never returned, so "Copy link" exists only right after creation (by design in the contract). A guest's own link is not in `GET /api/auth/me`; the web app keeps it in `sessionStorage` (this tab only) to let the guest sign in or copy the project through it. A guest who opens the project in a new tab, or after the tab was closed, has no "Sign in to keep this" path until the contract offers one (for example `GuestMe.entryPath`, or accepting the guest cookie on `POST /api/shares/resolve` and returning the project).
2. `PATCH /api/projects/:id/shares/:linkId` exists but the web app does not edit a live link (role, expiry, limits): revoke and create a new one. A "copy address again" would need a way to re-issue the token.
3. The activity SSE `session-ended` event is only sent while the stream is open; a guest whose link was revoked while the tab was offline learns it from the next request (a 401, handled).
4. `GET /api/users/lookup` is rate limited to 60/minute/user: the combobox sends one request per pause in typing (200 ms debounce, 2+ characters), which stays well below it.
5. A member's own `allowClone` is not in `GET /api/projects/:id/access` (and `ProjectSummary` has no such flag), so the workspace and the home list cannot offer "Copy to my account" to members. The only clone entry is `/s/:token` with a link that allows it, which makes the owner's per-member "Can copy" switch invisible to the member. Suggest `ProjectAccess.canClone`.

**Known limitations:** the profile name is saved on Enter or blur only (a guest's author id changes with the name, so half-typed names must not be sent). The Share dialog's People tab only manages existing accounts (adding by invite from the dialog is the Invites screen). A link's role, expiry or limit cannot be edited in place. Guests keep the name they chose per link: leaving and re-entering through the same link (new cookie) starts a new guest session, so comments written earlier are not editable from it. No UI yet for quotas, agent tokens, the admin Projects list or the audit log.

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

## 16. Implementation notes and deviations (P0 + P1)

Code: `apps/server/src/auth/*` (types, config, passwords, tokens, users/sessions/audit/limiter/settings repos, `roles.ts` role resolver, `authorize.ts`, `policy.ts` route table, `middleware.ts`, `routes.ts`, `admin.ts`, `ws.ts`, `scoped.ts`), `core/yjs-ws.ts`, `cli/admin.ts`. `AppContext.auth` is the `AuthService` (hand-built test contexts without it behave as `none`, via `authOf(ctx)`).

* **One route table.** `auth/policy.ts` `ROUTE_POLICY` maps every `METHOD pattern` to `public | authenticated | project(action) | admin | ws | mcp`. The guard middleware enforces it (a matched route without an entry answers 500 `route_unguarded`), and `test/auth-inventory.test.ts` fails when a registered route/websocket is missing there, when an entry is stale, or when the public list grows. `test/auth-matrix.test.ts` builds its rows from the same table.
* **Not accessible = 404, insufficient role = 403.** A project the caller has no role on answers 404 `not_found` (existence is not revealed); websockets use close code 4404 for it.
* **[deviation] Setup state is a persisted flag** (`settings.setup_pending` = id of the bootstrap admin, set only when that admin was created with the default password; cleared only when *that* account's password is replaced (own change, CLI/admin reset) or the account is disabled/deleted, so a second admin created in the meantime cannot lift it), separate from the per-user `must_change_password`. A user with only the per-user flag (admin reset, CLI) gets 403 `password_change_required` on everything but login / change-password / logout / config / me, and the rest of the instance keeps working. `GET /api/auth/me` is additionally allowed in setup state (the SPA needs it to know it must show the forced password screen).
* **[deviation] `X-Requested-With` is not required.** The Origin check is the CSRF control: a mutating request or websocket upgrade whose `Origin` is not the page's own origin (host match; scheme too when `TRUST_PROXY=0`), `PUBLIC_URL` or in `ALLOWED_ORIGINS` is refused (403 `bad_origin`, `Origin: null` included). Without `Origin`, a request carrying a session cookie must have `Sec-Fetch-Site: same-origin|none` (403 `origin_required`); cookie-less non-browser clients may omit it. Origin failures on websockets are refused before the upgrade (HTTP 403); auth failures after it close with 4401/4403/4404.
* **TRUST_PROXY** applies in `accounts` mode: N hops = the N-th entry from the right of `X-Forwarded-For` (0 = socket address only). `none` mode keeps the legacy behaviour (first `X-Forwarded-For` hop / `X-Real-IP`, all trusted).
* **Yjs read-only message [deviation from "custom message"]:** the standard y-protocols *auth* message is used (see appendix), so an unmodified y-websocket client keeps working and only logs a warning.
* **Sessions:** cookie `tc_session` (`__Host-tc_session` when Secure), 30 days sliding (DB write at most every 5 minutes, cookie re-issued daily), max 10 per user (oldest dropped), session ids shown to users are the first 16 hex chars of the stored SHA-256. Login limits: 10 failures per IP+username per 15 minutes lock that key for 1 minute, doubling with every further failure (cap 24 h), plus 60 failures per IP; a successful password during a lock is refused.
* **IPs (`SHOW_IPS`):** awareness `user.ip` is stamped from the connection (never from the client) and removed from the awareness sent to recipients who may not see it; persisted actors (activity, versions, threads) only carry an address when `SHOW_IPS=everyone`; JSON responses and the activity SSE are redacted for non-privileged callers (legacy rows). Addresses already inside the Y.Doc content (old thread authors) cannot be filtered: known gap.
* **Assets:** in `accounts` mode every asset whose (client-supplied) mime is outside an inline-safe allowlist (png/jpeg/gif/webp/avif/bmp/ico, pdf, fonts, audio, video; SVG inline under the sandbox CSP) is served as `application/octet-stream` + `Content-Disposition: attachment` + `Content-Security-Policy: sandbox`. `none` mode is unchanged.
* **CSP:** `default-src 'self'; script-src 'self' 'wasm-unsafe-eval' <sha256 of the inline theme snippet of the built index.html>; worker-src 'self' blob:; connect-src 'self' ws: wss:; img-src/font-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'; base-uri/form-action 'self'`. **[deviation]** Only the compiler worker script (`/assets/*.worker-*.js`) is served with an extra `'unsafe-eval'` (its wasm-bindgen glue calls `Function(...)`); the page keeps the strict policy. The preview reports six harmless "inline event handler" violations (typst.ts emits `onclick` on link-layer anchors, parsed into an inert template and stripped by `pageView.ts`); removing `onclick=` from the HTML string before parsing silences them.
* **MCP (P1 text; superseded by P4):** in `accounts` mode `/mcp` needs a session cookie (401 with a hint about API tokens otherwise). Every tool call goes through a principal-scoped view of the store/compile service (`auth/scoped.ts`, exhaustive over `ProjectStore`): only accessible projects are listed/resolved, role limits apply, created projects belong to the caller, the agent is named `<display name> (agent)` and `X-Collab-Name` is ignored. Per-token names and `agent:<userId>:<name>` author ids arrive with P4.
* **`ALLOW_PRIVATE_FETCH`:** false additionally blocks RFC 1918, CGNAT/Tailscale (100.64/10), benchmarking and IPv6 ULA ranges for the MCP URL fetch; loopback, link-local/metadata and multicast are blocked in both settings. DNS rebinding between check and connect is not closed yet (P3).
* **LSP confinement (accounts mode):** every role with read access gets a tinymist process, so the bridge confines it to the project directory: client `initializationOptions`/`didChangeConfiguration` are reduced to formatter/completion/lint/semantic-token preferences (no `typstExtraArgs`, root, font or output paths), `rootUri`/`workspaceFolders` are forced to the virtual root, any `...uri` field naming a `file:` URI outside `file:///project/` closes the socket (1008), and client `workspace/executeCommand` is answered with an error (the bridge's own commands are unaffected). `none` mode keeps the old pass-through. Still open: compiled Typst code can `#read` any file under the project directory only (root is the workspace); packages and fonts are shared by design.
* **Long-lived connections** are re-validated: Yjs (every 10 s and on client writes, at most every 2 s), LSP (10 s) and the activity SSE (heartbeat) close when the session ends, the user is disabled or access is removed; a role downgrade turns a Yjs connection read-only.
* **Additions beyond the original P1 list:** comment/suggestion REST endpoints (commenters cannot write the Y.Doc), `members`/`transfer`/`access` endpoints, admin user management (`/api/admin/users`, CLI `create-user`, `list-users`). `api_tokens` and `project_usage` exist as empty tables (migration 4) for P3/P4; `share_links` and `invites` are used since P2. Migrations 5 (guest session columns, `share_links.last_used_at`, `project_members.allow_clone`) and 6 (`invites.created_at`) are append-only: never edit an applied migration.
* **Verified in a browser:** `bun apps/server/scripts/csp-smoke.ts [accounts|none]` (needs `bun run build`, playwright-core via `PLAYWRIGHT_CORE=<path>`, and a Chromium) opens a project with an image asset in headless Chromium through the real server and fails on CSP violations or when the wasm compiler, worker, fonts, asset or either websocket was not loaded. Chromium only; the worker-only `'unsafe-eval'` relies on the browser honouring the worker script's own CSP header (Firefox/Safari untested).
* **Not done yet:** nothing of P0-P4 (see P4 notes for known gaps).

### P4 notes and deviations (MCP tokens, agent attribution)

* **Tokens** (`api_tokens`, migration 7 adds `expires_at`, `last_used_ip`): `tcp_` + 32 random bytes base64url; only the SHA-256 is stored, returned once, redacted from logs; at most `MAX_TOKENS_PER_USER` (20) active per account; `last_used_at` / `last_used_ip` move at most once a minute; audit: `token_create`, `token_update`, `token_revoke` (`by: owner|admin`), `token_first_use`. Deleting an already revoked token removes its row. Disabling the owner invalidates the tokens at once (they are not revoked, so re-enabling revives them).
* **Tokens work on `/mcp` only.** The `Authorization` header is ignored on every other route (a token is not a login, so a leaked agent token cannot reach accounts, sharing or the REST API; the `export_pdf` tool returns a link a signed-in browser user opens). The browser-debugging path (session cookie on `/mcp`) still works and gives an agent called `<display name> (agent)`.
* **Principal `token`:** `{ userId, tokenScope, tokenProjectId }`; authorization is the OWNER's current role on each project (`roles.ts`), capped by the token: `read` = viewer-level, one `projectId` = that project only (the others do not exist for it: `list_projects` shows just it), creating/deleting/transferring projects needs a `write` token without a project restriction, never `admin`. **[deviation]** an admin's token does not get "admin of everything": it acts with that admin's own projects and memberships. Compile and LSP caps and quotas are the owner's (the key is the account), the API rate limit is per token (`RATE_LIMIT_MCP_PER_MIN`, default 300; 429 + `Retry-After`).
* **Read/write is classified centrally** in `mcp/access.ts` (`TOOL_ACCESS`); `defineTool` refuses to register an unclassified tool, sets `readOnlyHint` from it, does not offer write tools to read-only tokens and refuses them if called anyway. The test generates its table from the live tool registry, so a new tool cannot ship unclassified. Read: listing/reading, search, compile, render, export link, locate/outline, list versions/comments/activity/own changes. Write: everything else (files, assets, projects, versions create/restore, comments, undo).
* **Agent identity:** name = token label + ` (agent)` (never headers or `clientInfo` in accounts mode; `none` mode keeps `X-Collab-Name` / `clientInfo`). `ClientIdentity` gains `ownerId`, `ownerName`; the agent's author id is **`agent:<ownerId>:<name>`** (`authors[...].id`, which also keys the virtual Yjs client id, the agent session and `agent_changes`/activity grouping), so two accounts' agents with the same label are different authors and different sessions. `authors` entries carry `ownerId` / `ownerName` for "claude-code (agent) - alice". Activity events, agent sessions (baseline version author), `agent_changes` and comment/message authors store the full identity including the owner. Entries written before P4 (`agent:<name>`, no owner) and `none`-mode agents keep their ids. MCP's "is this mine" logic (`list_comments needsResponse`, `list_my_changes`) compares author ids when present.
* **Origin / CORS:** a Bearer token without `Origin` passes the mutating-request check (and wins over a stray cookie); a foreign `Origin` is still refused.
* **Yjs file limit (P3 gap closed):** for writable accounts the update is applied first and the entries it ADDED to the `files` / `assets` maps beyond `MAX_FILES_PER_PROJECT` are removed again by a server transaction (the sender sees the entry vanish) and the client gets the y-protocols permission-denied message with reason **`file-limit`**. Applying first keeps the sender's Yjs clock chain intact; renames (delete + add), edits and deletions never count, projects already above the limit are grandfathered, admins are exempt. **Caveat for the quota reasons** (`quota-exceeded`, `doc-too-large`, `project-size-limit`): those updates are dropped, so later edits of that client can be held back by Yjs until it reconnects with a fresh document; the web app should reload / undo its local change when it receives one of these notices.
* **Known gaps:** token `last_used_ip` is the address the server saw (TRUST_PROXY applies); MCP has no per-tool rate limit; `export_pdf` links need a signed-in browser.

### P2 notes and deviations (sharing)

* **Principal `guest`:** a share-link session (cookie `tc_session`/`__Host-tc_session`, bound to the link in `sessions.guest_link_id`, 7 days idle, sliding). It resolves through the same `authorize()` path: exactly the link's role on the link's project (never owner), no account-level routes (403 `guest_forbidden`; allowed: `GET /api/auth/me`, `/api/session`, `/api/config`, fonts, packages, cite lookup, logout), no project list, no MCP, exports only while the admin setting `guest_export` is on (403 `guest_export_disabled`). The link is re-checked on every request and every websocket/SSE re-validation: revoked, expired, or switched to `require_account` ends the guest (sessions are deleted on revoke / delete / `require_account`; open Yjs, LSP and SSE connections are closed immediately via an in-process notification, otherwise within 10 s). With `guest_edit_links` off, existing editor guests are capped at commenting. `max_uses` counts joins (a guest rejoining with the same link and cookie, or an account that already has the role, does not count).
* **Identity:** `ClientIdentity.authorId` (`u:<userId>` for accounts, `g:<linkId>:<name>` for guests) and `guest: true` are stamped by the server in awareness, REST actors and thread authors; a guest has no `userId`. "Own comment" checks: accounts compare `authorId` (`u:<id>`); **guests compare `identity.sessionId`** (the id of their guest session, stamped on the author by the server and returned by `GET /api/auth/me`), never the display name: a second guest with the same name owns nothing of yours and renaming does not orphan your comments. Anything a guest wrote straight into the Y.Doc without that `sessionId` is not editable over REST. Guest name: the given display name or a random one; icon and colour are random and stored in the session.
* **Share link defaults:** expiry defaults to 7 days when neither `expires` nor `expiresAt` is given (`"never"` and `null` mean no expiry); an `editor` link without `requireAccount` needs `guest_edit_links`. The list shows status (`active|expired|revoked|exhausted`), uses, last use and the number of live guests, never the token. `PATCH {revoked:true}` keeps the row (history), `DELETE` removes it; both end the link's guests.
* **Joining as an account:** the grant is a membership (`project_members`, never downgrading an existing role, owners and admins keep theirs); with `allow_clone` on the link the member gets the clone permission.
* **Invites are re-checked at redeem time:** the creator must still exist and be enabled, an admin invite needs the creator to still be an admin, a non-admin creator needs `users_can_invite` and (for a project invite) still owns the project; otherwise the lookup says `{valid:false, reason:"unavailable"}` and registering is 410 `invite_invalid`.
* **Atomicity and hygiene:** `max_uses` is enforced by a conditional UPDATE (concurrent joins cannot exceed it); the hourly `prune()` also deletes guest sessions of revoked/expired/deleted links, and the list reports `activeGuests: 0` for links that are not active; the request log replaces link and invite tokens in paths (`/api/shares/:token/join`, `/api/invites/:token[/register]`, `/s/:token`, `/invite/:token`) by `:token`; connecting to a project refreshes stale `authors` entries of the connecting account.
* **Comment roots:** only `kind: "comment"` threads have a root message (deleting it deletes the thread); suggestion and pin messages are plain replies. Display names are limited to 32 characters everywhere (profile, register, admin create, guest join).
* **Invites (no SMTP):** `registration` (setting, env default `REGISTRATION`) `closed` = nothing self-service: invites can neither be created nor redeemed and open registration is refused (admins still create accounts directly); `invite` = invite links; `open` = anyone may register and invites also work. `users_can_invite` (setting/env `USERS_CAN_INVITE`) lets non-admin accounts create invites (kind `user` only, and for a project only one they manage); they see and delete only their own. An invite is single use (atomic), expires (default 7 days, max 90), may carry a project and a member role (default viewer), and an admin invite creates an admin. A registration that fails (taken username, weak password) does not consume the invite. Registered usernames: 3-32 characters `[a-z0-9._-]`, stored lower-case, case-insensitive unique (admin-created accounts keep the P1 rule: 2-32, upper case allowed). Register/invite endpoints are limited to 10 registrations per hour per IP; link/invite lookups to 30 per minute per IP.
* **Clone** (`POST /api/projects/:id/clone`): files, empty directories, assets and the main file; no versions, comments, authorship, activity, agent logs or members. Allowed for the owner and admins, and for members whose `allowClone` flag is set (by the owner via `PUT .../members {allowClone}` or by joining through a link with `allow_clone`); guests always need an account (403 `account_required`). Assets are re-uploaded under the new project's content-addressed keys (an S3 server-side copy is a later optimisation), so the two projects' blob GC never interferes. `auth/limits.ts` `assertCanCreateProject()` is the single quota hook (create, ZIP import, clone) for P3. **`none` mode:** clone works (it is not an account feature); every other P2 endpoint answers 404 `auth_disabled`.
* **Transfer:** `keepAccess` (`true`/`"editor"`, `"commenter"`, `"viewer"`, `false`; the old `keepAsEditor` still means `true`); the previous owner keeps clone permission; audited as `project_transfer {from,to,keepAccess}`.
* **Admin settings** (`GET/PATCH /api/admin/settings`): `registration`, `usersCanInvite`, `guestEditLinks`, `guestExport` (stored in `settings`, override the env defaults at runtime); `maxLinksPerProject` is read-only (env). There are no password-policy settings to expose (the policy is fixed: 10+ characters, denylist).
* **Test hardening:** the flaky Yjs tests came from `setInterval(…, 1e7)` overflowing to 1 ms and a strict `>` comparison for a 0 ms re-check interval; fixed (server uses `>=`, tests use in-range values, per-file default timeout 30 s, shared fixtures restored in `finally`).

* **Profile (`PATCH /api/auth/me`):** accounts and guests change their display name, icon and colour. The server re-stamps the awareness states of the caller's open Yjs sockets at once (others and the sender's own client receive the corrected entry), and rewrites the `authors` map entries whose `id` equals the old author id (`u:<userId>` / `g:<linkId>:<name>`; for guests the id changes with the name) in every loaded document; unloaded documents keep the old values until the web app rewrites its entry on the next edit. Older thread/message authors keep the identity they were written with.
* **Comments over REST:** edit/delete follow author ids: a message is "yours" when `message.author.authorId` (or the legacy `userId`) is yours. Messages written by the web app straight into the Y.Doc must therefore carry the stamped `authorId` (from `GET /api/auth/me`: `u:<id>` / guest `authorId`) to be editable over REST. Nobody (not even owners/admins) edits other people's text; owners/admins may delete any message or thread.
* **Session-ended notice:** the activity SSE sends `event: session-ended` / `data: {"reason":"revoked|expired|disabled|access-lost"}` and closes when the session or the access to the project goes away; Yjs and LSP sockets close with 4401/4404 and the same reason string as the close reason (the initial connect-time denials keep their descriptive reasons). `revoked` = signed out / session deleted / guest link revoked or deleted / account deleted, `expired` = idle or link expiry, `disabled` = account disabled, `access-lost` = still signed in but no longer allowed on the project.
* **`SHOW_IPS` audit (verified by `test/auth-profile.test.ts`):** with `none` or `admins` no address is persisted in project rows, activity, versions, the Yjs log, thread authors or the `authors` map; live presence carries it only to admins in `admins` mode; `/api/session`, JSON responses and the SSE are redacted for everybody else; the admin session list shows each session's address except with `none`. A user's own session list always shows their own addresses.

### P3 notes and deviations (quotas, limits, hardening)

* **One module:** `auth/limits.ts` (`Limits`, `assertCanCreateProject`, the store's `WriteGuard`). Every number is `0 = unlimited`; defaults come from env, the admin settings override them at runtime (`GET/PATCH /api/admin/settings`), per-user storage/project overrides live on the account (`PATCH /api/admin/users/:id {storageQuotaMb, maxProjects}`; `null` = instance default). Admins are exempt as actors and as owners; **`none` mode enforces nothing** except the old sanity caps (100 MiB per upload, 2 MiB per text file, 512 MiB ZIP, all with their old error codes); nothing is accounted or exposed there (`/api/account/usage` etc. are 404 `auth_disabled`).
* **Accounting** (`project_usage`, no schema change): `asset_bytes` = unique blob hashes of the live document, `text_bytes` = UTF-8 bytes of all text files, `version_bytes` = stored snapshots (gzip) **plus blobs that only versions still reference**; `file_count` is `projects.file_count` (text files + assets). The doc-derived part is refreshed whenever the document's metadata is mirrored to SQL (debounced 1 s, on eviction, on shutdown), so REST, MCP, agents, import, clone, restore and websocket edits are all counted by one path; versions refresh it on insert/remove/thin. Text bytes of documents above 256 KiB of text are recounted at most every 10 s. A recompute runs at startup and hourly, one project per tick off the request path, plus on demand (`POST /api/admin/usage/recompute`). The owner's usage is the sum over their projects (a blob shared by two of their projects is charged twice: projects are independent).
* **Quota levels:** `soft` (>= 100 %) refuses uploads, ZIP imports, copies, new projects and manual versions (`quota_exceeded`, `details.level = "soft"`); an upload that would cross the limit is refused too (used + size > limit). Text edits continue until `hard` (>= 110 %), then anything that grows text (REST, MCP, line tools, websocket) is refused (`details.level = "hard"`); shrinking is always allowed. The owner's quota applies to everyone editing the project; messages for others say that the owner is out of space (`details.isOwner: false`, `details.owner`). Import/clone check the size of the new project against the **caller's** storage.
* **Upload ceiling:** `min(MAX_UPLOAD_MB, owner's remaining storage, project's remaining size)`, checked against `Content-Length` before reading and again on the real bytes while streaming (chunked bodies and lying headers included; multipart bodies are read with a cap first and the file part is measured again). The refusal names the binding limit (`upload_too_large` / `quota_exceeded` / `project_size_limit`). MCP `upload_asset` by URL is capped by the same number before downloading.
* **Files per project:** `MAX_FILES_PER_PROJECT` counts text files + assets (not folders or packages); creating a file or asset beyond it is `file_limit`; projects already above it are grandfathered (nothing is deleted; they cannot add until below). ZIP import and clone refuse archives/projects above it. **Gap:** files created through the Yjs websocket (the editor's own "new file") are not blocked by this check (REST/MCP/import/clone are).
* **Live document:** `MAX_DOC_MB` is measured as the project's text bytes (proxy for the Yjs document); reached = `doc_too_large` for growth over REST/MCP and dropped additions on the websocket.
* **ZIP import:** the archive is inflated as a stream (`fflate` `Unzip`); limits count REAL bytes: entries (10 000), total decompressed size (512 MiB, lower when the caller's quota or `MAX_PROJECT_MB` is lower), kept files, expansion ratio (an archive that expands more than 250x once past 4 MiB is a bomb), path depth (32) and length (1024), single asset size; invalid paths are skipped as before. Export was already streamed (bounded by one asset chunk); the text files of the project are still read into memory first.
* **Websocket quota behaviour:** with the owner at 110 % (or the document/project size limit reached) the Yjs server drops incoming sync step 2 / update messages that **add** content (an update with only a delete set is applied, so users can free space) and sends the y-protocols permission-denied message with reason `quota-exceeded` (`doc-too-large`, `project-size-limit`), at most every 5 s. Messages in flight are judged against a 2 s old view of the owner's usage.
* **Rate limits** (in-memory, per process; `accounts` mode only): `RATE_LIMIT_API_PER_MIN` (600) per account / guest session / address for every `/api` call (and `/mcp`) except `/api/health` (headers `X-RateLimit-Limit|Remaining|Reset`, 429 `rate_limited` + `Retry-After`), `RATE_LIMIT_HEAVY_PER_MIN` (30) for compile, export (pdf/png/svg/zip), `check` and page renders (429 `rate_limited_heavy`). Concurrency caps: `MAX_COMPILES_PER_USER` for compiles/exports/renders/check over REST **and MCP** (429 `too_many_compiles`, `Retry-After: 2`), `MAX_LSP_PER_USER` language-server sockets (websocket closed with 4429, reason `too_many_lsp`), `MAX_WS_PER_IP` websocket connections (Yjs + LSP) per client address (4429 `too_many_connections`). Admins are exempt from the per-user caps. The existing login / share-link / register / lookup limits are unchanged.
* **SSRF (MCP `upload_asset` URL fetch):** DNS is resolved once per hop; **every** returned address must pass (loopback, link-local/metadata, multicast, unspecified; unless `ALLOW_PRIVATE_FETCH` also RFC 1918, CGNAT/Tailscale 100.64/10, 198.18/15, ULA fc00::/7; IPv4 embedded in IPv6 as `::ffff:`, `::a.b.c.d`, NAT64 `64:ff9b::` and 6to4 `2002::` is judged by the IPv4); the socket then connects to exactly that address (`lookup` pinned) with the original `Host`, SNI and certificate name, so a second DNS answer can never be used (rebinding closed); redirects (max 3) are re-validated hop by hop; size and 20 s total time are capped. The other outbound calls (package registry, Crossref/arXiv/Open Library) go to fixed hosts and are not user-controlled URLs.
* **Audit:** `GET /api/admin/audit`; quota overrides (`user_update` with `storageQuotaMb`, `maxProjects`, `quotaOverride.from`), settings (`settings_update` with `{from,to}` for limits), transfers, share/invite creation and revocation, session revocations, user create/update/delete are recorded; refusals by limits are **aggregated** into one `limit_hits` entry every 5 minutes (`detail.hits: [{kind, owner, count}]`, kinds `quota`, `project_count`, `project_size`, `file_limit`, `doc_size`, `rate_limit_api`, `rate_limit_heavy`, `ws_cap`, `lsp_cap`, `compile_cap`). 90-day retention (hourly prune).
* **Known gaps (P3):** rate limits and connection counters are per process (one server instance); a clone/import into a nearly full account is checked against the usage at that moment (concurrent uploads can overshoot by one upload); asset copies for clone go through the server (no S3 server-side copy); per-user numbers are recomputed lazily for projects without a row; `MAX_DOC_MB` measures text bytes, not the encoded Yjs state.

## 17. API appendix (P0 + P1 + P2 + P3)

Conventions: JSON bodies, errors `{ "error": { "code", "message", "details"? } }`. Browser requests are same-origin with cookies; mutating requests need a matching `Origin` (browsers send it). `none` mode: every endpoint below that is account-related answers 404 `auth_disabled` (except `GET /api/auth/config`, `logout` which is a no-op `{ok:true}`, and `GET /api/projects/:id/access` which answers owner/all-true); project endpoints behave as before. Shared TypeScript types: `packages/shared/src/auth.ts` (`AuthConfigInfo`, `AuthUser`, `AuthMe`, `ProjectAccess`, `ProjectMembers`, `ProjectAuthFields`, `AdminUser`, `WS_CLOSE`, `YJS_MSG_AUTH`, ...).

**Error codes.** 401 `unauthenticated` (no/invalid/expired session, disabled account), 401 `invalid_credentials` (login), 403 `forbidden` (role too low), 403 `setup_required`, 403 `password_change_required`, 403 `bad_origin`, 403 `origin_required`, 404 `not_found` (also: no access), 404 `auth_disabled`, 404 `user_not_found`, 409 `username_taken` / `last_admin` / `owns_projects` / `cannot_delete_self`, 400 `weak_password` (`details.reason`: `too_short|too_long|too_common|same_as_username|same_as_current`), 429 `too_many_attempts` (`details.retryAfterSec`, `Retry-After` header), 500 `route_unguarded`.

**Cookie.** `tc_session` (plain http) or `__Host-tc_session` (Secure, https / `COOKIE_SECURE=true`); `HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000`. The value is an opaque 43-char token; never readable from JS.

### Auth

* `GET /api/auth/config` (public) -> `{ mode: "accounts"|"none", registration: "closed"|"invite"|"open", setupRequired: boolean, guestEditLinks: boolean, showIps: "everyone"|"admins"|"none", version: string }`
* `POST /api/auth/login` `{ username, password }` -> 200 `{ user: AuthUser, mustChangePassword: boolean, setupRequired: boolean }` + `Set-Cookie`. 401 `invalid_credentials` (same message for unknown user / wrong password / disabled), 429 `too_many_attempts`.
* `POST /api/auth/logout` -> `{ ok: true }`, clears the cookie (works without a session).
* `GET /api/auth/me` -> `{ user: AuthUser, mustChangePassword, setupRequired }` (allowed in setup state / forced change).
* `POST /api/auth/change-password` `{ currentPassword, newPassword }` -> `{ ok: true, user: AuthUser, setupRequired }`. 403 `invalid_credentials` (wrong current), 400 `weak_password`. Keeps the current session, ends all others, clears the forced-change flag (and the instance setup state when an admin did it).
* `GET /api/auth/sessions` -> `AuthSessionInfo[]` `{ id, current, createdAt, lastSeenAt, expiresAt, ip, userAgent }`
* `DELETE /api/auth/sessions/:id` -> `{ ok: true, current: boolean }` (404 for ids that are not the caller's)
* `POST /api/auth/logout-all` -> `{ ok: true, revoked: number }` (including this session; clears the cookie)
* `AuthUser` = `{ id, username, displayName, role: "admin"|"user", icon, color, mustChangePassword, createdAt, lastLoginAt }`

### Projects and access

* Project JSON (`GET /api/projects`, `GET/PATCH /api/projects/:id`, `POST /api/projects`, `POST /api/projects/import`) gains, in accounts mode, `ownerId`, `ownerName`, `role: "owner"|"editor"|"commenter"|"viewer"` and `viaAdmin?: true` (admin sees it only because they are admin). `GET /api/projects` lists only accessible projects (owned + member; admin: all).
* `GET /api/projects/:id/access` -> `{ role, canEdit, canComment, canManage, canClone, viaAdmin? }` (`canClone`: owners/admins always, members by their `allowClone` flag, guests by the link's `allow_clone` (the copy itself still needs an account), none mode true). `canManage` = rename / main file / members / delete / transfer.
* `GET /api/projects/:id/members` (manage) -> `{ owner: UserRef|null, members: [{ id, username, displayName, icon, color, role: "editor"|"commenter"|"viewer", addedBy, createdAt }] }`
* `PUT /api/projects/:id/members` `{ userId | username, role }` -> same body as GET (adds or changes; the owner cannot be added: 400; unknown user 404 `user_not_found`)
* `DELETE /api/projects/:id/members/:userId` -> members body
* `POST /api/projects/:id/transfer` `{ userId | username, keepAsEditor?: boolean }` (owner or admin) -> `{ ok: true, owner, members }`
* Permissions per route are the `ROUTE_POLICY` table in `apps/server/src/auth/policy.ts` (viewer: read; commenter: + comment; editor: + edit; owner/admin: + manage/delete/transfer).

### Comments and suggestions over REST (for roles that cannot write the Y.Doc)

`GET /api/projects/:id/threads?file=&includeResolved=1` -> `ThreadInfo[]` (read); `POST .../threads` `{ kind: "comment"|"suggestion"|"pin", file, from, to, text?, replacement? }` -> 201 `ThreadInfo` (comment); `POST .../threads/:tid/replies` `{ text }` (comment); `POST .../threads/:tid/resolve` `{ resolved }` (comment; commenters only for threads they started, else 403); `POST .../threads/:tid/accept|reject` (edit). Thread authors are stamped from the account (`author.userId`).

### Admin (instance admins only)

* `GET /api/admin/users` -> `AdminUser[]` (`AuthUser` + `disabled`, `projectCount`, `storageQuotaBytes`, `maxProjects`)
* `POST /api/admin/users` `{ username, displayName?, role?: "user"|"admin", password? }` -> 201 `{ user: AdminUser, temporaryPassword? }`. Without `password` a one-time temporary password is generated and returned once; the user must change it at first sign-in. Usernames: 2-32 chars `[A-Za-z0-9._-]`, case-insensitive unique (409 `username_taken`).
* `PATCH /api/admin/users/:id` `{ disabled?, role?, displayName?, storageQuotaBytes?: number|null, maxProjects?: number|null }` -> `AdminUser` (limits are stored placeholders until P3; disabling ends the user's sessions and open connections; 409 `last_admin` if it would leave no enabled admin)
* `POST /api/admin/users/:id/reset-password` -> `{ ok: true, temporaryPassword }` (forces a change, ends sessions, clears lockouts)
* `DELETE /api/admin/users/:id[?transferTo=<userId>]` -> `{ ok: true, transferredProjects }`; 409 `owns_projects` unless `transferTo` names another enabled account; the last admin and yourself cannot be deleted.
* All of these write audit entries (`user_create`, `user_update`, `password_reset`, `user_delete`, `member_set`, `member_remove`, `project_transfer`, `login_ok|login_fail|login_blocked`, `lockout`, `logout`, `logout_all`, `session_revoke`, `password_change[_fail]`, `bootstrap_admin`, `adopt_projects`, `password_reset_cli`). Passwords and tokens are never logged.
* CLI (same database, run in the container as `docker compose exec app bun run admin ...`): `reset-password <username>`, `create-user <username> [--admin] [--password <pw>] [--name <display name>]` (prints a temporary password when none is given), `list-users`.

### Websockets

* `GET /ws/yjs/:projectId`, `GET /ws/lsp/:projectId`: authenticated with the session cookie on the upgrade request, `Origin` checked (refused with HTTP 403 before the upgrade). A denied caller is accepted and closed at once with code **4401** (not signed in / session ended / disabled), **4403** (`setup_required`, `password_change_required`, forbidden) or **4404** (no such project **or** no access). Do not auto-reconnect on 4401/4403/4404; ask `/api/auth/me` / `/api/projects/:id/access`.
* **Read-only (viewer, commenter) Yjs connections:** reads, sync step 1 and awareness work; client sync step 2 and update messages are dropped (the document never changes). The server sends the y-protocols auth *permission denied* message (outer message type `2`, inner `0`, then a var-string reason) right after connecting, when the role changes, and (at most every 5 s) whenever a write was dropped. Reason: `read-only:viewer` or `read-only:commenter`. An unmodified `y-websocket` `WebsocketProvider` logs it; to react, override `provider.messageHandlers[2]` with `(enc, dec, provider) => authProtocol.readAuthMessage(dec, provider.doc, (_doc, reason) => ...)` (`y-protocols/auth`). The editor should also be read-only from `GET /api/projects/:id/access`; the server drop is the real enforcement. Commenters comment through the REST thread endpoints.
* **Awareness identity is server-stamped:** in accounts mode every awareness state's `user` is overwritten with `{ name, icon, color, userId, kind: "human", ip }` from the account (other fields of `user` are kept; `ip` is removed per `SHOW_IPS`). Clients should show these values and not try to set their own. The server echoes the corrected state back to the sender.
* Access changes apply to open sockets within ~10 s (closed with 4401/4404; a downgrade makes the socket read-only).

### Configuration

`AUTH_MODE`, `ADMIN_USERNAME`, `ADMIN_PASSWORD`, `REGISTRATION`, `ALLOWED_ORIGINS`, `COOKIE_SECURE`, `TRUST_PROXY`, `SHOW_IPS`, `ALLOW_PRIVATE_FETCH`, `ALLOW_GUEST_EDIT_LINKS` (see README). Dev: `scripts/dev.sh` exports `AUTH_MODE=none` unless set, because the SPA has no login screens before P5.

### Sharing, guests, invites, registration (P2)

New error codes: 403 `guest_forbidden`, `guest_export_disabled`, `guest_edit_disabled`, `account_required`, `clone_not_allowed`, `registration_closed`; 404 `link_not_found`; 409 `too_many_links`, `link_revoked`; 410 `link_gone` (`details.reason`: `revoked|expired|exhausted`), `invite_invalid` (`details.reason`: `unknown|expired|used`; unknown is 404); 429 `rate_limited` (`details.retryAfterSec`, `Retry-After`).

**Config.** `GET /api/auth/config` additionally returns `guestExport: boolean` and `usersCanInvite: boolean` (true only when registration is not `closed`); `registration`, `guestEditLinks`, `guestExport` are the live (admin-overridable) values.

**Share links** (owner or admin; `ShareLinkInfo` in `packages/shared/src/auth.ts`)
* `GET /api/projects/:id/shares` -> `ShareLinkInfo[]` newest first: `{ id, label, role: "viewer"|"commenter"|"editor", requireAccount, allowClone, createdAt, expiresAt|null, maxUses|null, useCount, lastUsedAt|null, revokedAt|null, status: "active"|"expired"|"revoked"|"exhausted", createdBy: {id, displayName}|null, activeGuests }`
* `POST /api/projects/:id/shares` `{ role, label?, requireAccount?, allowClone?, expires?: "1h"|"1d"|"7d"|"30d"|"never", expiresAt?: epochMs|null, maxUses?: 1..100000|null }` -> 201 `{ link: ShareLinkInfo, token, url }`. `url` = `<PUBLIC_URL or request origin>/s/<token>`; the token is returned only here. 403 `guest_edit_disabled`, 409 `too_many_links`.
* `PATCH /api/projects/:id/shares/:linkId` any of `{ label, role, requireAccount, allowClone, expires, expiresAt, maxUses, revoked: true }` -> `ShareLinkInfo` (409 `link_revoked` when already revoked). `revoked: true` or switching on `requireAccount` signs the link's guests out at once.
* `DELETE /api/projects/:id/shares/:linkId` -> `{ ok: true, endedGuests }`. A link id that belongs to another project is 404.

**Entry page** (public; Origin-checked; 30 requests/minute/IP; 403 `setup_required` while the instance is in setup state)
* `POST /api/shares/resolve` `{ token }` -> `ShareResolveInfo` `{ project: {id,name,mainFile,fileCount,updatedAt}, role, requireAccount, allowClone, label, signedIn, alreadyHasAccess }`. 404 `link_not_found`, 410 `link_gone`.
* `POST /api/shares/:token/join` `{ displayName? }`
  * signed-in account -> `{ ok: true, kind: "user", projectId, role }` (membership recorded; open the project);
  * otherwise, link without `requireAccount` -> `{ ok: true, kind: "guest", projectId, role, linkId, name, icon, color, authorId, sessionId }` + guest session cookie (7 days idle). 403 `account_required` (the SPA should send the visitor to login/register and come back), 403 `guest_edit_disabled`.
* `GET /api/auth/me` for a guest -> `GuestMe` `{ kind: "guest", project: {id,name}, role, linkId, name, icon, color, authorId, sessionId, allowClone, setupRequired }`. Accounts get the same body as before plus `kind: "user"` (also in the login/register responses).
* Guests may call: project endpoints allowed by their role (including both websockets, the activity stream, thread endpoints, exports while `guestExport`: `GET export.zip|export.pdf|export.png.zip|export.svg.zip` and `POST compile`), `GET /api/session`, `/api/config`, fonts, packages, cite lookup, `POST /api/auth/logout`. Everything else answers 403 `guest_forbidden` (list/create projects, templates, sessions, admin, lookup, MCP) or 404 (other projects).
* Websocket close codes for guests are the same: 4401 when the link is revoked/expired or the session ended, 4404 for another project. Awareness `user` of a guest: `{ name, icon, color, kind: "human", guest: true, authorId: "g:<linkId>:<name>", ip? }` (no `userId`); accounts additionally carry `authorId: "u:<userId>"`.

**Clone**
* `POST /api/projects/:id/clone` `{ name? }` -> 201 project JSON (as `GET /api/projects/:id`, owned by the caller) plus `skipped: string[]` (asset paths whose blob was missing). Default name `"<name> (copy)"`. 403 `clone_not_allowed`, 403 `account_required`.
* `PUT /api/projects/:id/members` additionally takes `allowClone?: boolean`; `ProjectMember.allowClone` is returned.
* `POST /api/projects/:id/transfer` `{ userId|username, keepAccess?: boolean|"editor"|"commenter"|"viewer" }` (old `keepAsEditor` still accepted).

**Users lookup** `GET /api/users/lookup?q=` (accounts only, 60/minute/user) -> `[{ id, username, displayName, icon, color }]` (max 10; prefix of username, display name or a word of it; enabled accounts, not yourself).

**Invites and registration**
* `POST /api/admin/invites` (admins; other accounts only with `usersCanInvite`; 409 `registration_closed` while registration is `closed`) `{ kind?: "user"|"admin", projectId?, projectRole?: "viewer"|"commenter"|"editor", note?, expires?: "1h"|"1d"|"7d"|"30d", expiresAt? }` -> 201 `{ invite: InviteInfo, token, url }` (`url` = `<base>/invite/<token>`, the token is shown once). `InviteInfo` `{ id, kind, note, createdAt, expiresAt, createdBy, usedBy: {id,username}|null, usedAt, project: {id,name}|null, projectRole, status: "active"|"used"|"expired" }`.
* `GET /api/admin/invites` -> `InviteInfo[]` (admins: all; others: their own). `DELETE /api/admin/invites/:id` -> `{ ok: true }` (admins any, others their own).
* `GET /api/invites/:token` (public, 30/minute/IP) -> `InviteLookup`: `{ valid: true, kind, inviterName, project: {id,name}|null, projectRole|null, note, expiresAt }` or `{ valid: false, reason: "unknown"|"expired"|"used"|"closed"|"unavailable" }` (always 200).
* `POST /api/invites/:token/register` `{ username, displayName?, password }` (public, 10 registrations/hour/IP) -> 201 `{ kind: "user", user: AuthUser, mustChangePassword: false, setupRequired: false, joinedProject: {id,name,role}|null }` + session cookie (the user is logged in). 400 invalid username / `weak_password`, 409 `username_taken`, 404/410 `invite_invalid`, 403 `registration_closed`.
* `POST /api/auth/register` `{ username, displayName?, password }` -> 201 as login (only when registration is `open`, otherwise 403 `registration_closed`; same rate limit).
* `GET /api/admin/settings` -> `AdminSettings` `{ registration, usersCanInvite, guestEditLinks, guestExport, maxLinksPerProject }`; `PATCH /api/admin/settings` with any of the first four -> the new settings (admins only).

**Audit kinds added:** `share_create`, `share_update`, `share_revoke`, `share_delete`, `share_join`, `invite_create`, `invite_delete`, `invite_used`, `user_create` (`via: "invite"|"open"`), `settings_update`, `project_clone`, `project_transfer` (`keepAccess`), `member_set`.

### P2 additions: profile, comment editing, admin sessions, session-ended

* `PATCH /api/auth/me` `{ displayName?, icon?, color? }` (at least one). **Presets only:** `icon` must be one of the shared `AVATAR_ICONS` (never the agent's `robot`, no URLs or uploads), `color` one of the shared `IDENTITY_COLORS` palette (hex values are rejected); `displayName` is free text, trimmed, 1-32 characters, no control characters (400 otherwise; the same rule applies to guest join, registration, admin create/patch). New accounts and guests get a random preset icon and colour. -> `AuthMe` for accounts / `GuestMe` for guests (see above for the live effects). 400 on invalid values, 401 anonymous. Audited as `profile_update`.
* `PATCH /api/projects/:id/threads/:tid/messages/:mid` `{ text }` -> `ThreadInfo` (sets `editedAt`; 403 unless the message is yours). `DELETE .../messages/:mid` -> `{ ok: true, threadDeleted: boolean, thread: ThreadInfo|null }` (own message; owners/admins any; deleting the root message deletes the thread under the thread rule). `DELETE /api/projects/:id/threads/:tid` -> `{ ok: true }` (your own thread as long as nobody else replied; owners/admins any thread). All need the `comment` permission (commenters, editors, owners, admins, comment-capable guests).
* `GET /api/admin/users/:id/sessions` -> `AuthSessionInfo[]` (`current` is always false); `DELETE /api/admin/users/:id/sessions/:sid` -> `{ ok: true }`; `DELETE /api/admin/users/:id/sessions` -> `{ ok: true, revoked }`. Audited as `session_revoke_admin`; open sockets and streams of that user end with reason `revoked`.
* **Activity SSE:** when the caller's session or access ends the stream sends `event: session-ended` + `data: {"reason":"revoked"|"expired"|"disabled"|"access-lost"}` and then closes (`event: ready` / `activity` / `: hb` are unchanged). Websockets close with code 4401 (not signed in any more) or 4404 (no access) and the reason as the close reason.

### P3: usage, limits, audit

**Errors** (all `413` unless noted; body `{error:{code,message,details?}}`):
* `quota_exceeded`: `details = { level: "soft"|"hard", usedBytes, limitBytes, owner: {id, displayName}|null, isOwner: boolean }`; for the projects-per-user limit `details = { level: "soft", what: "projects", projects, maxProjects, isOwner: true }`. `isOwner: false` means a collaborator hit the OWNER's limit: say so in the UI ("the owner is out of space").
* `upload_too_large` (`details.limitBytes`), `file_limit` (`details.limit`, `details.count`), `project_size_limit` (`details.limitBytes`), `doc_too_large` (`details.limitBytes`); `payload_too_large` remains for ZIP bombs, ZIP size and text files over 2 MiB.
* `429`: `rate_limited`, `rate_limited_heavy`, `too_many_compiles`, `too_many_lsp` (details `{retryAfterSec, limit?}`, header `Retry-After`).
* Every `/api/*` response (except `/api/health`) carries `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset` (seconds); 429s carry `Retry-After`.

**Websockets.** (P4: reason `file-limit`: an added file/asset entry beyond the limit was reverted.) Close code **4429** (`WS_CLOSE.tooManyConnections`), reason `too_many_connections` (per-address cap, Yjs and LSP) or `too_many_lsp`; do not auto-reconnect in a tight loop (back off 5+ s). Yjs: while the owner is at 110 % or the document/project is full, edits that add content are dropped and the client receives the y-protocols *permission denied* message (outer type 2, inner 0) with reason **`quota-exceeded`**, **`doc-too-large`** or **`project-size-limit`** (rate-limited to one per 5 s); the web app should show "storage full" and keep the editor writable for deletions. (Read-only roles keep getting `read-only:<role>`.)

**Usage**
* `GET /api/account/usage` (accounts only) -> `AccountUsage` `{ usedBytes, limitBytes|null, level: "ok"|"soft"|"hard", projects: {count, max|null}, byProject: [{id,name,bytes}] (largest first), limits: EffectiveLimits }`, `EffectiveLimits = { maxUploadBytes, maxFilesPerProject, maxProjectBytes, maxDocBytes }` (null = unlimited). `limitBytes: null` for admins.
* `GET /api/projects/:id/usage` (owner/admin) -> `ProjectUsageInfo` `{ projectId, assetBytes, textBytes, versionBytes, totalBytes, fileCount, updatedAt, limits, owner: {id, displayName, usedBytes, limitBytes|null, level}|null }`.
* `POST /api/admin/usage/recompute` `{ projectId? }` -> `{ ok, projectId, usage }` (one project, synchronously) or `{ ok, scheduled: n }` (all projects, one per tick in the background).

**Admin**
* `GET /api/admin/users` -> `AdminUser[]` gains `storageQuotaMb` (override in MiB, null = default, 0 = unlimited), `usedBytes`, `effectiveStorageBytes` (null = unlimited) and `effectiveMaxProjects` (null = unlimited) next to `storageQuotaBytes` / `maxProjects`.
* `PATCH /api/admin/users/:id` additionally `{ storageQuotaMb?: int >= 0 | null, maxProjects?: int >= 0 | null }` (`storageQuotaBytes` is still accepted); audited with `quotaOverride.from`.
* `GET /api/admin/settings` / `PATCH` additionally carry `defaultUserStorageMb, defaultUserMaxProjects, maxProjectMb, maxUploadMb, maxFilesPerProject, maxDocMb, maxCompilesPerUser, maxLspPerUser, maxWsPerIp` (integers >= 0; 0 = unlimited; effective values are returned).
* `GET /api/admin/projects?q=&sort=updated|size|files|name|owner|created&limit=&offset=` -> `{ projects: AdminProjectRow[], total }`, `AdminProjectRow = { id, name, ownerId, ownerName, createdAt, updatedAt (last activity), fileCount, assetBytes, textBytes, versionBytes, totalBytes, memberCount, linkCount (active share links) }`; `q` matches project name, owner username/display name or project id.
* `GET /api/admin/audit?limit=100&before=<id>&kind=&actor=<userId|username>` -> `{ entries: AuditEntryInfo[], nextBefore: number|null }`, `AuditEntryInfo = { id, at, kind, actor: {id, username, displayName}|null, actorIp: string|null (null with SHOW_IPS=none), target, detail }`; newest first; `nextBefore` is the id to pass as `before` for the next page (null at the end); `limit` max 500.

### P4: API tokens for MCP agents (exact shapes)

Tokens authenticate **only `/mcp`**: `Authorization: Bearer tcp_<43 base64url chars>` (a session cookie is still accepted there for browser debugging; Bearer tokens are ignored on every other route). Plaintext is returned once at creation; only its SHA-256 is stored.

```ts
type ApiTokenInfo = {
  id: string;
  label: string;                      // 1-40 chars; becomes the agent's display name: "<label> (agent)"
  scope: "read" | "write";
  projectId: string | null;           // restricted to one project
  projectName: string | null;
  createdAt: number; expiresAt: number | null;
  lastUsedAt: number | null; lastUsedIp: string | null;   // updated at most once per minute; ip null with SHOW_IPS=none
  revokedAt: number | null;
  status: "active" | "expired" | "revoked";
};
type AdminTokenInfo = ApiTokenInfo & { userId: string; username: string; displayName: string };
```

* `GET /api/account/tokens` -> `ApiTokenInfo[]` (newest first; accounts only: guests get 403 `guest_forbidden`).
* `POST /api/account/tokens` `{ label, scope: "read"|"write", projectId?: string|null, expiresInDays?: 1..3650|null }` -> 201 `{ token: "tcp_...", info: ApiTokenInfo }`. `projectId` must be a project the caller can access (404 otherwise). 409 `too_many_tokens` beyond `MAX_TOKENS_PER_USER` (default 20, active tokens). Audited (`token_create`).
* `PATCH /api/account/tokens/:id` `{ label }` -> `ApiTokenInfo` (the agent's name changes for future writes).
* `DELETE /api/account/tokens/:id` -> `{ ok: true }`: revokes at once (the next `/mcp` call is 401); deleting an already revoked token removes its row. Audited (`token_revoke`).
* `GET /api/admin/tokens?user=<id|username>` -> `AdminTokenInfo[]`; `DELETE /api/admin/tokens/:id` -> `{ ok: true }` (revoke).
* `none` mode: all token routes answer 404 `auth_disabled`; `/mcp` stays open (names via `X-Collab-Name`/clientInfo as before).
* `/mcp` errors: 401 `unauthenticated` (nothing sent) or `invalid_token` (unknown, revoked, expired or owner disabled), always with `WWW-Authenticate: Bearer realm="typst-collab"`; 403 `forbidden` for a write tool with a read-only token (as a tool error).
