import { test as base, expect, type BrowserContext, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { Api } from "./api.ts";
import { ADMIN_PASSWORD, ADMIN_USER, ARTIFACTS_DIR, PROJECT_SERVER, USER_PASSWORD, readStack, type ServerInfo } from "./env.ts";

export interface TestUser {
  id: string;
  username: string;
  displayName: string;
  password: string;
  /** Signed-in API client (own session). */
  api: Api;
}

export interface TestProject {
  id: string;
  name: string;
}

let counter = 0;
/** Unique, readable, lower-case names: `<prefix>-<worker><counter><random>`. */
export const uniq = (prefix: string) => `${prefix}-${(++counter).toString(36)}${Math.random().toString(36).slice(2, 6)}`.toLowerCase();

interface WorkerFixtures {
  server: ServerInfo;
  /** Signed-in administrator (accounts mode) or an anonymous client (none mode: everything is open). Do not log it out or change its password. */
  admin: Api;
}

interface TestFixtures {
  /** Create an account through the admin API and sign it in (accounts mode only). */
  newUser: (opts?: { username?: string; displayName?: string; role?: "user" | "admin"; password?: string }) => Promise<TestUser>;
  /** Create a project (optionally from a template, with extra text files) owned by `owner`. */
  newProject: (owner?: Api | TestUser, opts?: { name?: string; template?: string; files?: Record<string, string> }) => Promise<TestProject>;
  /** Put a signed-in session into a browser context (no UI login), so the page starts authenticated. */
  signIn: (context: BrowserContext, who: TestUser | Api) => Promise<void>;
  /** `loginAs(page, user)`: sign the page's browser context in (session cookie injected, no UI round trip); reload/navigate afterwards. */
  loginAs: (page: Page, who: TestUser | Api) => Promise<void>;
  /** A fresh browser context (own cookies, own localStorage = own identity), optionally signed in. */
  openContext: (who?: TestUser | Api) => Promise<BrowserContext>;
  /** `await page.goto` of a project as `who` in a fresh context, waiting for the editor to be ready. */
  openProject: (project: TestProject, who?: TestUser | Api) => Promise<Page>;
  /** Save a screenshot (never an assertion) to e2e/artifacts/screenshots/<project>/<name>.png. */
  shot: (page: Page, name: string) => Promise<void>;
  skipIfStackMissing: void;
}

/**
 * Chromium's HTTP cache fails the second of two concurrent downloads of the same 28 MB compiler wasm on a cold profile
 * (net::ERR_CACHE_WRITE_FAILURE) and the app then sits on a stuck "Engine stopped" preview (see README, known issues).
 * Playwright disables the HTTP cache for contexts that have a route installed, so a pass-through route on the wasm is enough.
 */
export async function avoidColdCacheRace(context: BrowserContext) {
  await context.route("**/*.wasm", (route) => route.continue());
}

export const test = base.extend<TestFixtures, WorkerFixtures>({
  context: async ({ context }, use) => {
    await avoidColdCacheRace(context);
    await use(context);
  },

  server: [async ({}, use, workerInfo) => {
    const stack = readStack();
    const name = PROJECT_SERVER[workerInfo.project.name];
    if (!name) throw new Error(`no server mapped to project ${workerInfo.project.name}`);
    // with `skipReason` (no docker, no S3) nothing was started: hand out a placeholder, the auto fixture below skips the test
    await use(stack.servers[name] ?? { name, url: "http://127.0.0.1:1", mode: "none", adminReady: false });
  }, { scope: "worker" }],

  admin: [async ({ server }, use) => {
    const api = await Api.create(server.url);
    if (server.mode === "accounts" && server.adminReady && !readStack().skipReason) await api.login(ADMIN_USER, ADMIN_PASSWORD);
    await use(api);
    await api.dispose();
  }, { scope: "worker" }],

  baseURL: async ({ server }, use) => { await use(server.url); },

  skipIfStackMissing: [async ({}, use) => {
    const reason = readStack().skipReason;
    test.skip(!!reason, reason ?? "");
    await use();
  }, { auto: true }],

  newUser: async ({ admin, server }, use) => {
    const made: TestUser[] = [];
    await use(async (opts = {}) => {
      if (server.mode !== "accounts") throw new Error("newUser needs an accounts server");
      const username = opts.username ?? uniq("u");
      const displayName = opts.displayName ?? `User ${username}`;
      const password = opts.password ?? USER_PASSWORD;
      const r = await admin.post("/api/admin/users", { username, displayName, role: opts.role ?? "user", password });
      if (r.status !== 201) throw new Error(`create user failed: ${r.status} ${JSON.stringify(r.body)}`);
      const api = await Api.create(server.url);
      await api.login(username, password);
      const u: TestUser = { id: r.body.user.id, username, displayName, password, api };
      made.push(u);
      return u;
    });
    await Promise.all(made.map((u) => u.api.dispose()));
  },

  newProject: async ({ admin }, use) => {
    await use(async (owner, opts = {}) => {
      const api = owner ? ("api" in owner ? owner.api : owner) : admin;
      const name = opts.name ?? uniq("proj");
      const r = await api.post("/api/projects", { name, templateId: opts.template ?? "blank" });
      if (r.status !== 201) throw new Error(`create project failed: ${r.status} ${JSON.stringify(r.body)}`);
      for (const [path, text] of Object.entries(opts.files ?? {})) {
        const w = await api.call("PUT", `/api/projects/${r.body.id}/files/${path}`, { data: text, headers: { "content-type": "text/plain; charset=utf-8" } });
        if (!w.ok) throw new Error(`write ${path} failed: ${w.status} ${JSON.stringify(w.body)}`);
      }
      return { id: r.body.id as string, name };
    });
  },

  signIn: async ({ server }, use) => {
    await use(async (context, who) => {
      const api = "api" in who ? who.api : who;
      const c = await api.sessionCookie();
      await context.addCookies([{ name: c.name, value: c.value, url: server.url, httpOnly: true, sameSite: "Lax" }]);
    });
  },

  loginAs: async ({ signIn }, use) => {
    await use((page, who) => signIn(page.context(), who));
  },

  openContext: async ({ browser, server, signIn }, use) => {
    const opened: BrowserContext[] = [];
    await use(async (who) => {
      const ctx = await browser.newContext({ baseURL: server.url, viewport: { width: 1440, height: 900 }, locale: "en-US", timezoneId: "UTC", serviceWorkers: "block" });
      opened.push(ctx);
      await avoidColdCacheRace(ctx);
      if (who) await signIn(ctx, who);
      return ctx;
    });
    await Promise.all(opened.map((c) => c.close().catch(() => {})));
  },

  openProject: async ({ openContext }, use) => {
    await use(async (project, who) => {
      const ctx = await openContext(who);
      const page = await ctx.newPage();
      await page.goto(`/p/${project.id}`);
      await waitForEditor(page);
      return page;
    });
  },

  shot: async ({}, use, testInfo) => {
    await use(async (page, name) => {
      const dir = join(ARTIFACTS_DIR, "screenshots", testInfo.project.name);
      mkdirSync(dir, { recursive: true });
      await page.screenshot({ path: join(dir, `${name}.png`), fullPage: false });
    });
  },
});

export { expect };

/** The CodeMirror editor of the open file. */
export const editorOf = (page: Page) => page.locator(".cm-content").first();

/** Wait until the workspace is usable: editor mounted and connected to the document. */
export async function waitForEditor(page: Page) {
  await expect(editorOf(page)).toBeVisible({ timeout: 30_000 });
}

/** Replace the whole document text through the keyboard (works with Yjs: select all, type). */
export async function setEditorText(page: Page, text: string) {
  const ed = editorOf(page);
  await ed.click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.press("Delete");
  await page.keyboard.insertText(text);
}

/** A share link made through the API: its address (shown only once by the server) and id. */
export async function createShare(api: Api, projectId: string, body: Record<string, unknown> = {}): Promise<{ id: string; token: string; url: string; path: string }> {
  const r = await api.post(`/api/projects/${projectId}/shares`, { role: "viewer", expires: "7d", ...body });
  if (r.status !== 201) throw new Error(`create share failed: ${r.status} ${JSON.stringify(r.body)}`);
  const path = new URL(r.body.url).pathname; // /s/<token>
  return { id: r.body.link.id, token: r.body.token, url: r.body.url, path };
}
