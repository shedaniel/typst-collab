# End-to-end tests

A [Playwright Test](https://playwright.dev/docs/intro) suite that drives the real thing: the production build of the SPA, served by the
real `apps/server` (Bun + Hono + Yjs + SQLite), with a real S3 (MinIO), `typst` and `tinymist`. It runs locally and in GitHub Actions.

It is a **standalone package** (own `package.json` and `bun.lock`, like `scripts/loadtest`), not a workspace of the root package, so the
Dockerfile's `bun install --frozen-lockfile` and the root lockfile are untouched.

```bash
# once
bun run e2e:install          # bun install in e2e/ + Playwright Chromium (from the repo root)

bun run e2e                  # everything (about 45 s on a laptop with 4 workers)
bun run e2e:smoke            # only the @smoke subset
bun run e2e:none             # the open-mode project only
bun run e2e:accounts         # every accounts-mode project: accounts + admin + limits + bootstrap
bun run e2e:ui               # Playwright UI mode (time travel, locator picker)
bun run e2e:report           # open the last HTML report
bun run e2e -- --project=accounts            # one project (none | accounts | admin | limits | bootstrap): `accounts` alone omits first-login, registration, invites, quota and file-limit
bun run e2e -- tests/accounts/links.spec.ts  # one file
bun run e2e -- -g "viewer"                   # by title
cd e2e && npx playwright test --debug        # headed, with the inspector
```

## What the suite starts by itself

The global setup (`support/global-setup.ts`) starts everything it needs on **random free ports with a temp data dir** and removes it at
the end (also after a failed run or Ctrl-C). It never uses ports 3000/5173/9000, `./data`, the repo `.env` or any docker volume of a
developer stack, and the servers get an explicit minimal environment (nothing from your shell, such as `AUTH_MODE` or `S3_*`, leaks in).

| What | How |
|---|---|
| S3 | A MinIO container: `docker run --rm --name tc-e2e-minio-<pid>-<random> -p 127.0.0.1::9000 --tmpfs /data` with the image from `docker-compose.yml` (`bitnamilegacy/minio`). Nothing is persisted, `docker rm -f` at the end. Or point `E2E_S3_ENDPOINT` at an existing S3 (see below). |
| SPA | `vite build --outDir e2e/.run/web-dist` (reused while it is newer than `apps/web/src`, `packages/shared`, ...). Or `E2E_WEB_DIST=<dir>` (CI builds once and passes `apps/web/dist`). |
| typst, tinymist | `TYPST_BIN` / `TINYMIST_BIN`, else `<repo>/.tools/`, else `PATH`, else `scripts/fetch-tools.sh` is run. |
| Fonts | `FONT_DIR`, else `<repo>/.tools/fonts` (`scripts/fetch-fonts.sh`, needs docker). Without a font pack documents using packaged fonts only warn. |
| Servers | Five `bun apps/server/src/index.ts` processes, one per *server* below, each with its own `DATA_DIR`, bucket and port; logs go to `e2e/artifacts/server-logs/`. |

| Server / Playwright project | Mode | Used for |
|---|---|---|
| `none` | `AUTH_MODE=none` | The open mode (parity): editor, preview, completion, files, export, collaboration, comments, versions, spell check, palette, find |
| `accounts` | accounts, admin password preset | Everything account related that is safe to run in parallel: sign-in, sharing, share links, agents/MCP, admin screens, security, axe |
| `admin` | accounts | Specs that change **instance-wide settings**: registration modes, invites, guest edit links, per-user storage quota. Never shared with `accounts` |
| `limits` | accounts, `MAX_FILES_PER_PROJECT=3` | The per-project file limit |
| `bootstrap` | accounts, fresh (no `ADMIN_PASSWORD`) | First start: `admin/admin`, setup state, forced password change. Serial |

All servers run with raised rate limits (`RATE_LIMIT_*`, `MAX_WS_PER_IP`, `MAX_LSP_PER_USER`, ...) because every test comes from one address.
The limits that are hard-coded in the server (share resolve 30/min per IP, registration 10/hour per IP, login lockout after 10 failures) are
budgeted by the tests: users are created through the admin API, and the lockout test uses a throw-away username.

Two groups are **serial and not repeatable against the same servers**: `tests/bootstrap` (the first password change happens once per instance; the file never retries)
and `tests/admin/registration.spec.ts` (walks the instance-wide registration mode closed, open, invite; it resets the mode in `beforeAll`, so a retry is safe). The hard-coded
per-address budgets (login lockout, share resolve 30/min, registration 10/hour) also fill up when you re-run the same servers many times in UI mode
without restarting: stop and start `bun run e2e:ui` again if specs begin to fail with 429.

### Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `E2E_S3_ENDPOINT` | _(start MinIO)_ | Use this S3 instead of starting a container. Credentials: `E2E_S3_ACCESS_KEY` / `E2E_S3_SECRET_KEY` (default `typstcollab` / `change-me-minio-secret`). Buckets `e2e-<run>-<server>` are created and **left behind** (an S3 API has no cheap bucket delete): use a disposable S3 |
| `E2E_MINIO_IMAGE` | `docker.io/bitnamilegacy/minio:2025.7.23-debian-12-r5` | MinIO image (needs `minio` as an entrypoint and an S3 on :9000) |
| `E2E_SKIP_IF_NO_DOCKER` | unset | No docker and no `E2E_S3_ENDPOINT`: skip every test with a clear message instead of failing the run |
| `E2E_WEB_DIST` | _(build to `e2e/.run/web-dist`)_ | An existing production build of `apps/web` |
| `E2E_REBUILD` | unset | Rebuild the SPA even if the cached build looks fresh |
| `TYPST_BIN`, `TINYMIST_BIN`, `FONT_DIR`, `BUN_BIN` | see above | Tool locations |
| `E2E_WORKERS` | 4 (CI: 2) | Playwright workers |
| `E2E_KEEP` | unset | Keep the temp dir (data, server logs) after the run and print its path |
| `E2E_PACKAGE_CACHE_DIR` | temp | Where the servers cache `@preview` packages (none of the specs needs the network) |
| `E2E_A11Y_REPORT_ONLY` | unset | axe findings are written to `artifacts/a11y/` but never fail the run (to refresh the allowlist) |

## Layout

```
e2e/
  playwright.config.ts      projects, reporters, retries (CI: 1), traces
  support/
    global-setup.ts         MinIO + SPA build + servers, teardown
    env.ts                  stack description passed to the workers (E2E_STACK), shared constants
    fixtures.ts             test = base.extend({ server, admin, newUser, newProject, signIn, openContext, openProject, shot })
    api.ts                  JSON client with its own cookie jar that sends the same-origin Origin header
    ui.ts                   loginViaUi, openAccountMenu, signOutViaUi
    workspace.ts            locators/waits: waitForPreview, waitForLsp, editorText, treeItem, toast ...
    yclient.ts              a y-websocket client for Node (cookie + Origin), for the websocket security tests
    mcp.ts                  MCP SDK client over Streamable HTTP with a Bearer token
    a11y.ts                 axe-core wrapper and the documented ALLOWLIST
  tests/none | accounts | admin | limits | bootstrap
  artifacts/                (git-ignored) report/, test-results/ (traces, failure screenshots), screenshots/, a11y/, server-logs/
```

### Fixtures you will use

- `newUser({ displayName?, role? })` creates an account through the admin API and signs an API client in (`user.api`). One account per test: never log the shared `admin` out, change its password or revoke its sessions.
- `newProject(owner?, { name?, template?, files? })`; `files` are written through the REST API, so specs start from a known document.
- `openProject(project, who?)` opens `/p/<id>` in a **fresh browser context** (its own cookies and its own random identity), signed in as `who` (no UI login, the session cookie is injected). Call it twice for two collaborators.
- `openContext(who?)` is the same without opening a page; `signIn(context, who)` injects a session.
- `createShare(api, projectId, { role, expiresAt, requireAccount })` returns the link address (shown only once by the server).
- `shot(page, name)` saves `artifacts/screenshots/<project>/<name>.png` (never an assertion).

## Debugging

- `bun run e2e:ui` opens UI mode: pick a test, watch it, inspect the DOM at every step, use the locator picker.
- A failed test keeps a **trace** (`artifacts/test-results/<test>/trace.zip`): `npx playwright show-trace <zip>`, or open the HTML report (`bun run e2e:report`) and click the trace. In CI traces are recorded on the first retry.
- `E2E_KEEP=1 bun run e2e -- --project=accounts -g "revok"` keeps the temp dir so you can read the server's SQLite and logs; `artifacts/server-logs/*.log` are always kept.
- `PWDEBUG=1 npx playwright test -g "title"` (inspector), `--headed`, `--workers=1` for ordering problems.
- Run a server by hand: the setup prints each URL (`[e2e] server accounts at http://127.0.0.1:...`) but stops it at the end; use `E2E_KEEP` plus `bun apps/server/src/index.ts` with the same env if you need a long-lived one.

## CI

`.github/workflows/ci.yml` (actions pinned by commit SHA, `permissions: contents: read`, `concurrency` cancels older runs of the same ref):

| Job | When | What |
|---|---|---|
| `check` | push to `main`, PRs | `bun install --frozen-lockfile`, typecheck of all workspaces, server + web tests, web build, typecheck of `e2e/` |
| `docker` | push to `main`, PRs | buildx build with the GitHub layer cache; starts the compose stack in a **throwaway project** (`tc-ci-<run>-<attempt>`, `-f docker-compose.yml -f .github/compose.ci.yml`, ephemeral loopback port), waits for the image's healthcheck, calls `/api/health` and `/api/auth/config`, tears down with `-p <that name>` and removes exactly its two volumes |
| `e2e-smoke` | push to `main`, PRs | `.github/actions/e2e-setup` (bun, caches for `~/.bun/install/cache`, `.tools` and Playwright, toolchain, fonts, web build), then `bun run smoke`. Report + artifacts uploaded on failure |
| `e2e-full` | nightly (03:17 UTC) and manually (`Run workflow` with `full`) | the whole suite; artifacts always uploaded. Note: `schedule` only fires from the default branch |

CI uses the same global setup as a laptop: MinIO is started with `docker run` (a service container cannot override the image's entrypoint and
command, which the bitnami image needs). `E2E_WEB_DIST` points at the build made once by the setup action. Retries are 1 in CI (`CI=true`), 0 locally.

Running the workflow locally with [`act`](https://github.com/nektos/act) is possible but not required: `act -j check` works as is;
`act -j e2e-smoke --container-options "--network host"` needs the host docker socket (act mounts it) and host networking so the MinIO
container's published port is reachable; the `docker` job and the font pack stage need a real docker daemon. Running the pieces directly
(`bun run e2e:smoke`, the compose steps from the workflow in a shell) is simpler.

## Adding a test

1. Put the spec in the folder of the server it needs (`tests/none`, `tests/accounts`, ...). Anything that changes **instance-wide** settings belongs in `tests/admin` (or `tests/limits`/`bootstrap`), never in `accounts`.
2. Create your own users and projects with the fixtures; do not depend on data of another test; do not share state between tests of a parallel file.
3. Use role/label locators and web-first assertions (`await expect(locator).toBeVisible()`, `expect.poll`). **No `waitForTimeout`**. The app has no `data-testid`s on purpose: prefer `getByRole` / `getByLabel`. For waiting on the preview use `waitForPreview(page)`, for completion `waitForLsp(page)`.
4. API assertions should check the **error code** (`body.error.code`), not only the status, otherwise `setup_required` passes a `403` check vacuously.
5. Tag a test `{ tag: "@smoke" }` if it protects a critical path and is fast (the whole smoke run should stay under ~3 minutes).
6. Hard-coded server limits (login lockout, share/registration rate limits) are per address and shared by every test of a server: budget them, or use a throw-away user.

## Accessibility and screenshots

`support/a11y.ts` runs axe-core (WCAG 2 A/AA) on the login page, home, workspace, the share dialog and a few more. It fails only on **serious** and **critical**
violations that are not in `ALLOWLIST` (each entry has a reason; these are real findings for `apps/web`: delete the entry when fixed). All findings (every impact) are
written to `artifacts/a11y/<project>-<name>.json`. Screenshots of key screens are taken (not asserted) into `artifacts/screenshots/<project>/`.

## Known issues the suite works around

- **Cold-cache wasm download race.** On a fresh browser profile the preview and the warm-up worker download the 28 MB Typst compiler at the same time; Chromium's HTTP cache can fail the second one (`net::ERR_CACHE_WRITE_FAILURE`) and the preview then stays on "Engine stopped" or "failed to load file (access denied)" until the next edit. The fixtures install a pass-through route for `*.wasm` on every context (Playwright disables the HTTP cache for routed contexts), which removes the race. The app-side fix is to download the compiler once (single flight) and to retry/recompile after a failed download; remove the route in `support/fixtures.ts` when that is done.
