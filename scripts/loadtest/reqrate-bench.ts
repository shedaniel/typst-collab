/**
 * Per-request overhead of the HTTP stack: tiny responses, 100 keep-alive clients for 8 s, with the JSON access log on vs LOG_SILENT=1.
 * `bun reqrate-bench.ts [--tag base]`  (answers: does the per-request stat() / access log / cors middleware matter?)
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { BASE, download, log, save, sleep, startServer, stats, summarizeDl, summarizeProbe, readProbe } from "./lib";
const tag = process.argv.includes("--tag") ? process.argv[process.argv.indexOf("--tag") + 1]! : "base";
const dist = process.env.WEB_DIST_DIR!;
const smallJs = readdirSync(join(dist, "assets")).find((f) => /^apl-.*\.js$/.test(f)) ?? readdirSync(join(dist, "assets")).find((f) => f.endsWith(".js"))!;
const targets = [["/api/health", "api"], ["/favicon.svg", "static tiny (stat + sendFile)"], [`/assets/${smallJs}`, "static 2 KB js, br"], ["/api/fonts/default", "font catalog 47 KB"]] as const;
const out: any = { tag, rows: [] };
for (const silent of [false, true]) {
  const s = await startServer(`reqrate-${silent ? "silent" : "log"}-${tag}`, { env: silent ? { LOG_SILENT: "1" } : {} });
  await sleep(1500);
  for (const [path, label] of targets) {
    const t0 = Date.now();
    const r = await download({ url: BASE + path, clients: 100, durationMs: 8000, headers: { "accept-encoding": "br" }, workers: 3 });
    const sum = summarizeDl(r.recs, r.wallMs);
    const p = summarizeProbe(readProbe(s.probeFile, t0 + 1000, Date.now()));
    const row = { accessLog: !silent, path, label, reqPerSec: Math.round(sum.requests / (r.wallMs / 1000)), p50: sum.total.p50, p99: sum.total.p99, errors: sum.errors, serverCpuPct: p.cpuPctMean, lagMaxMs: p.lagMaxMs };
    out.rows.push(row); log(JSON.stringify(row));
  }
  await s.stop();
}
save(`reqrate-${tag}`, out);
