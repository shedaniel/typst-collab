/**
 * Browser smoke: serves the built SPA (apps/web/dist) through the real server and opens a project in headless Chromium,
 * failing on any Content-Security-Policy violation or on a workspace that does not come up.
 *
 *   bun apps/server/scripts/csp-smoke.ts [accounts|none]          (default: accounts)
 *
 * Needs `bun run build` first, playwright-core (PLAYWRIGHT_CORE=<path to the package> if it is not resolvable) and a Chromium
 * (PLAYWRIGHT_CHROMIUM=<executable> if Playwright's own download is not present). Uses a temp data dir and an in-memory blob store.
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createApp, serve } from "../src/core/app";
import { loadConfig } from "../src/core/config";
import { MemoryBlobStore } from "../test/helpers";

process.env.LOG_SILENT = "1";
const mode = process.argv[2] === "none" ? "none" : "accounts";
const root = resolve(import.meta.dir, "../../..");
const tools = join(root, ".tools");
const pw = await import(process.env.PLAYWRIGHT_CORE ?? "playwright-core");
const chromium = (pw.chromium ?? pw.default?.chromium) as import("playwright-core").BrowserType;

const dir = mkdtempSync(join(tmpdir(), "tc-csp-smoke-"));
const env: Record<string, string> = {
  DATA_DIR: dir, AUTH_MODE: mode, ADMIN_PASSWORD: "smoke-test-password", WEB_DIST_DIR: join(root, "apps/web/dist"),
  ...(existsSync(join(tools, "typst")) ? { TYPST_BIN: join(tools, "typst"), TINYMIST_BIN: join(tools, "tinymist") } : {}),
  ...(existsSync(join(tools, "fonts")) ? { FONT_DIR: join(tools, "fonts") } : {}),
};
const config = loadConfig(env);
const core = await createApp({ config, blobs: new MemoryBlobStore() });
const server = serve(core.app, 0);
const base = `http://localhost:${server.port}`;
const kill = setTimeout(() => { console.error("smoke: hard timeout"); process.exit(3); }, 120_000);
let failed = false;
try {
  let ownerId: string | null = null;
  let cookie: { name: string; value: string } | null = null;
  if (mode === "accounts") {
    const res = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ username: "admin", password: env.ADMIN_PASSWORD }) });
    if (!res.ok) throw new Error(`login failed: ${res.status}`);
    const [name, value] = res.headers.getSetCookie()[0]!.split(";")[0]!.split("=") as [string, string];
    cookie = { name, value };
    ownerId = ((await res.json()) as { user: { id: string } }).user.id;
  }
  const project = await core.store.createProject({ name: "Smoke", templateId: "article", ownerId });
  // an image asset the document references, so the preview must fetch it (images / blobs through the CSP)
  const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
  await core.store.putAsset(project.id, "pic.png", PNG, "image/png");
  await core.store.writeText(project.id, "main.typ", `${await core.store.readText(project.id, "main.typ")}\n#image("pic.png", width: 2cm)\n`);

  const browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHROMIUM ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM } : {}), timeout: 30_000 });
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  if (cookie) await context.addCookies([{ name: cookie.name, value: cookie.value, url: base }]);
  const page = await context.newPage();
  const problems: string[] = [];
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener("securitypolicyviolation", (e) => (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} blocked ${e.blockedURI} (${e.sourceFile ?? ""}:${e.lineNumber})`));
  });
  // Known and benign: the preview parses the renderer's link layer (typst.ts emits `onclick="handleTypstLocation(...)"` on <a>) into an
  // inert <template> and strips the attributes itself (features/preview/pageView.ts), but Chromium still reports the parse as a blocked
  // inline handler. Nothing executes either way. The web phase can silence it by removing `onclick=` from the HTML string before parsing.
  const benign = (t: string) => /inline event handler/.test(t);
  page.on("console", (m) => { if (/Content Security Policy|Refused to|violat/i.test(m.text()) && !benign(m.text())) problems.push(`console: ${m.text()}`); });
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  const failedRequests: string[] = [];
  const ok: string[] = [];
  page.on("response", (r) => {
    if (r.status() >= 400 && !r.url().includes("/api/auth/")) failedRequests.push(`${r.status()} ${r.url()}`);
    else if (r.status() < 400) ok.push(new URL(r.url()).pathname);
  });
  const sockets: string[] = [];
  page.on("websocket", (ws) => sockets.push(new URL(ws.url()).pathname.split("/").slice(0, 3).join("/")));

  await page.goto(`${base}/p/${project.id}`, { waitUntil: "load", timeout: 30_000 });
  await page.waitForSelector(".cm-content", { timeout: 30_000 });
  // let the preview compile (wasm + worker + fonts) and the LSP/websockets connect
  await page.waitForTimeout(12_000);
  const all = await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);
  const violations = all.filter((v) => !v.startsWith("script-src-attr blocked inline"));
  const benignCount = all.length - violations.length;
  const csp = (await page.request.get(base + "/")).headers()["content-security-policy"];
  const loaded = {
    wasm: ok.some((u) => u.endsWith(".wasm")),
    worker: ok.some((u) => /\.worker-[^/]*\.js$/.test(u)),
    font: ok.some((u) => /\.(ttf|otf|woff2?)$/.test(u) || u.startsWith("/api/fonts/files/")),
    dictionary: ok.some((u) => /\.(dic|aff)$/.test(u)),
    asset: ok.some((u) => u.includes(`/api/projects/${project.id}/assets/pic.png`) || u.includes(`/api/projects/${project.id}/blobs/`)),
    yjsSocket: sockets.includes("/ws/yjs"),
    lspSocket: sockets.includes("/ws/lsp") || !existsSync(join(tools, "tinymist")),
  };
  const previewReady = await page.evaluate(() => !!document.querySelector("svg.typst-doc, .typst-page, [class*=preview] svg, [class*=preview] canvas"));
  console.log(JSON.stringify({ mode, cspHeader: !!csp, violations, benignInlineHandlerReports: benignCount, problems, previewReady, loaded, failedRequests: failedRequests.slice(0, 10) }, null, 2));
  if (violations.length || problems.length) failed = true;
  if (mode === "accounts" && !csp) failed = true;
  // the checks above are only meaningful if the heavy parts really ran under the policy
  for (const k of ["wasm", "worker", "font", "asset", "yjsSocket", "lspSocket"] as const) if (!loaded[k]) { console.error(`smoke: ${k} was never loaded`); failed = true; }
  await browser.close();
} catch (e) {
  console.error("smoke failed:", e);
  failed = true;
} finally {
  clearTimeout(kill);
  server.stop(true);
  core.close();
  rmSync(dir, { recursive: true, force: true });
}
console.log(failed ? "SMOKE FAILED" : "SMOKE OK");
process.exit(failed ? 1 : 0);
