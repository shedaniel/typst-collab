/**
 * Part 5: real browsers. `bun browser-bench.ts [--tag base] [--n 10,30] [--throttle none,20mbit]`
 * N Chromium contexts (separate caches) open the same populated project (report + images + CJK font use) at once.
 * Per context: time to the preview boot steps (console "[preview boot] <step> done") and to the first rendered page in .pv__pages,
 * bytes on the wire (Playwright request sizes, cache hits have 0), then a warm reload and a second tab in the same context.
 */
import { chromium, type BrowserContext, type Page } from "playwright-core";
import { readFileSync } from "node:fs";
import { BASE, createProject, log, populateProject, q, save, sleep, startServer, stats, readProbe, summarizeProbe, withProbes } from "./lib";

const arg = (n: string, d: string) => (process.argv.includes(`--${n}`) ? process.argv[process.argv.indexOf(`--${n}`) + 1]! : d);
const tag = arg("tag", "base");
const Ns = arg("n", "10,30").split(",").map(Number);
const throttles = arg("throttle", "none,20mbit").split(",");
const COLD_SERVER = process.argv.includes("--cold-server");
const sysFreeMB = async () => { const p = Bun.spawn(["vm_stat"], { stdout: "pipe" }); const t = await new Response(p.stdout).text(); const g = (k: string) => Number(new RegExp(`${k}:\\s+(\\d+)`).exec(t)?.[1] ?? 0) * 16384 / 1048576; return Math.round(g("Pages free") + g("Pages inactive") + g("Pages speculative")); };

const s = await startServer(`browser-${tag}`);
if (!COLD_SERVER) { for (let i = 0; i < 600; i++) { if (readFileSync(s.logFile, "utf8").includes("static assets precompressed")) break; await sleep(500); } }
const project = await createProject("lt-browser", "report");
await populateProject(project.id, { images: 4, extraKB: 20, cjk: true });
const url = `${BASE}/p/${project.id}`;
const browser = await chromium.launch({ args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const out: any = { tag, url: "/p/<id>", coldServer: COLD_SERVER, runs: [] };

interface PageResult { bootMs: Record<string, number>; firstRenderMs: number | null; bytes: number; wasmBytes: number; fontBytes: number; requests: number; cached: number; errors: string[]; wasmFetchMs: number | null }
async function load(page: Page, label: string, throttle: string): Promise<PageResult> {
  const res: PageResult = { bootMs: {}, firstRenderMs: null, bytes: 0, wasmBytes: 0, fontBytes: 0, requests: 0, cached: 0, errors: [], wasmFetchMs: null };
  const t0 = performance.now();
  page.on("console", (m) => { const t = m.text(); const mm = /\[preview boot\] (\w+) done in ([\d.]+) s/.exec(t); if (mm && !(mm[1]! in res.bootMs)) res.bootMs[mm[1]!] = Math.round(performance.now() - t0); if (m.type() === "error") res.errors.push(t.slice(0, 120)); });
  page.on("pageerror", (e) => res.errors.push(String(e).slice(0, 120)));
  const started = new Map<any, number>();
  page.on("request", (r) => started.set(r, performance.now()));
  page.on("requestfinished", async (r) => {
    try {
      const sz = await r.sizes(); const u = r.url();
      const body = sz.responseBodySize + sz.responseHeadersSize;
      res.requests++; res.bytes += body; if (sz.responseBodySize === 0) res.cached++;
      if (/\.wasm/.test(u)) { res.wasmBytes += body; if (/compiler/.test(u)) res.wasmFetchMs = Math.round(performance.now() - (started.get(r) ?? t0)); }
      if (/\/api\/fonts\/files\//.test(u) || /typst-fonts/.test(u)) res.fontBytes += body;
    } catch {}
  });
  if (throttle !== "none") {
    const cdp = await page.context().newCDPSession(page);
    const mbit = Number(/(\d+)mbit/.exec(throttle)![1]);
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 40, downloadThroughput: (mbit * 1e6) / 8, uploadThroughput: (mbit * 1e6) / 8 / 4 });
  }
  try {
    await page.goto(url, { waitUntil: "commit", timeout: 60_000 });
    await page.waitForSelector(".pv__pages > *", { timeout: Number(process.env.LT_RENDER_TIMEOUT_MS ?? 120_000) });
    res.firstRenderMs = Math.round(performance.now() - t0);
    await sleep(1500); // let trailing requests (fonts, thumbnails) finish
  } catch (e) { res.errors.push("TIMEOUT/" + String(e).slice(0, 100)); }
  return res;
}
const summarize = (rs: PageResult[]) => ({
  ok: rs.filter((r) => r.firstRenderMs !== null).length, failed: rs.filter((r) => r.firstRenderMs === null).length,
  firstRenderMs: stats(rs.map((r) => r.firstRenderMs).filter((x): x is number => x !== null)),
  compilerReadyMs: stats(rs.map((r) => r.bootMs["compiler"]).filter((x): x is number => x !== undefined)),
  wasmFetchMs: stats(rs.map((r) => r.wasmFetchMs).filter((x): x is number => x !== null)),
  bytesPerPageMB: +(rs.reduce((a, r) => a + r.bytes, 0) / rs.length / 1048576).toFixed(2), wasmBytesPerPageMB: +(rs.reduce((a, r) => a + r.wasmBytes, 0) / rs.length / 1048576).toFixed(2), fontBytesPerPageMB: +(rs.reduce((a, r) => a + r.fontBytes, 0) / rs.length / 1048576).toFixed(2),
  requestsPerPage: Math.round(rs.reduce((a, r) => a + r.requests, 0) / rs.length), cachedRequestsPerPage: Math.round(rs.reduce((a, r) => a + r.cached, 0) / rs.length), errors: [...new Set(rs.flatMap((r) => r.errors))].slice(0, 4),
});

/** Cache test: ONE persistent profile (real disk HTTP cache, unlike Playwright's incognito-style contexts): cold tab, second tab, reload, new browser session. */
if (process.argv.includes("--cache-test")) {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { RUN_DIR } = await import("./lib");
  const hits = () => readFileSync(s.logFile, "utf8").split("\n").filter((l) => l.includes("typst_ts_web_compiler_bg")).map((l) => { try { return JSON.parse(l).status as number; } catch { return 0; } });
  const fontHits = () => readFileSync(s.logFile, "utf8").split("\n").filter((l) => l.includes("/api/fonts/files/") ).length;
  const profile = mkdtempSync(join(RUN_DIR, "pw-profile-"));
  const rows: any[] = [];
  const launch = () => chromium.launchPersistentContext(profile, { headless: true, args: ["--no-sandbox"] });
  let ctx = await launch();
  const step = async (name: string, fn: () => Promise<PageResult>) => {
    const h0 = hits().length, f0 = fontHits();
    const r = await fn();
    const wasmReqs = hits().slice(h0), fonts = fontHits() - f0;
    const row = { step: name, firstRenderMs: r.firstRenderMs, wasmServerRequests: wasmReqs.length, wasmServerStatuses: wasmReqs, fontFileServerRequests: fonts, browserSeenBytesMB: +(r.bytes / 1048576).toFixed(2), wasmBytesMB: +(r.wasmBytes / 1048576).toFixed(2), fontBytesMB: +(r.fontBytes / 1048576).toFixed(2), requests: r.requests, cachedByBrowser: r.cached, errors: r.errors };
    rows.push(row); log(`cache-test ${name}: ${JSON.stringify(row)}`);
  };
  const p1 = await ctx.newPage();
  await step("1 cold first tab", () => load(p1, "cold", "none"));
  const p2 = await ctx.newPage();
  await step("2 second tab, same profile", () => load(p2, "tab2", "none"));
  await step("3 reload of tab 1", async () => { const t0 = performance.now(); const res: PageResult = { bootMs: {}, firstRenderMs: null, bytes: 0, wasmBytes: 0, fontBytes: 0, requests: 0, cached: 0, errors: [], wasmFetchMs: null }; p1.on("requestfinished", async (r) => { try { const sz = await r.sizes(); res.requests++; res.bytes += sz.responseBodySize + sz.responseHeadersSize; if (sz.responseBodySize === 0) res.cached++; if (/\.wasm/.test(r.url())) res.wasmBytes += sz.responseBodySize; if (/fonts\/files|typst-fonts/.test(r.url())) res.fontBytes += sz.responseBodySize; } catch {} }); await p1.reload({ waitUntil: "commit" }); await p1.waitForSelector(".pv__pages > *", { timeout: 120_000 }); res.firstRenderMs = Math.round(performance.now() - t0); await sleep(1500); return res; });
  await ctx.close(); ctx = await launch();
  const p4 = await ctx.newPage();
  await step("4 new browser session, warm disk cache", () => load(p4, "new-session", "none"));
  await ctx.close(); rmSync(profile, { recursive: true, force: true });
  out.cacheTest = rows;
  await browser.close();
  await fetch(`${BASE}/api/projects/${project.id}`, { method: "DELETE" });
  save(`browser-cache-${tag}`, out);
  await s.stop();
  process.exit(0);
}

for (const throttle of throttles) {
  for (const N of Ns) {
    const free = await sysFreeMB();
    if (free < N * 260 + 2500) { log(`skipping N=${N}: only ${free} MB free`); out.runs.push({ N, throttle, skipped: `only ${free} MB RAM free` }); continue; }
    log(`N=${N} throttle=${throttle} (free ${free} MB)`);
    const contexts: BrowserContext[] = await Promise.all(Array.from({ length: N }, () => browser.newContext()));
    const pages = await Promise.all(contexts.map((c) => c.newPage()));
    const r = await withProbes(s, async () => {
      const cold = await Promise.all(pages.map((p) => load(p, "cold", throttle)));
      return { cold };
    });
    // warm reload in the same context (HTTP cache populated), and a second tab in the same context
    const t1 = Date.now();
    const warm = await Promise.all(pages.slice(0, Math.min(N, 10)).map(async (p) => { const np = await p.context().newPage(); const x = await load(np, "second-tab", throttle); return x; }));
    const row = { N, throttle, cold: summarize(r.value.cold), secondTabSameContext: summarize(warm), health: { p99: +r.health.lat.p99.toFixed(1), max: +r.health.lat.max.toFixed(1), over100: r.health.over100 }, srv: r.server, freeMBAfter: await sysFreeMB() };
    out.runs.push(row);
    log(`  cold: first render p50/p95/max=${row.cold.firstRenderMs.p50}/${row.cold.firstRenderMs.p95}/${row.cold.firstRenderMs.max} ms ok=${row.cold.ok}/${N} bytes/page=${row.cold.bytesPerPageMB}MB (wasm ${row.cold.wasmBytesPerPageMB}MB, fonts ${row.cold.fontBytesPerPageMB}MB) errors=${JSON.stringify(row.cold.errors)}`);
    log(`  2nd tab: first render p50/max=${row.secondTabSameContext.firstRenderMs.p50}/${row.secondTabSameContext.firstRenderMs.max} bytes/page=${row.secondTabSameContext.bytesPerPageMB}MB wasm ${row.secondTabSameContext.wasmBytesPerPageMB}MB cached reqs=${row.secondTabSameContext.cachedRequestsPerPage}/${row.secondTabSameContext.requestsPerPage}`);
    log(`  server: health max=${row.health.max} lagMax=${row.srv.lagMaxMs} rssPeak=${row.srv.rssPeakMB} cpu=${row.srv.cpuPctMean}%`);
    await Promise.all(contexts.map((c) => c.close()));
    await sleep(3000);
  }
}
await browser.close();
await fetch(`${BASE}/api/projects/${project.id}`, { method: "DELETE" });
save(`browser-${tag}${COLD_SERVER ? "-coldserver" : ""}`, out);
await s.stop();
