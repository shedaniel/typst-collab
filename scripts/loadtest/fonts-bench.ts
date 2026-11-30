/**
 * Part 2: font pack API. `bun fonts-bench.ts [--tag base]`
 *  /api/fonts/default (catalog), /api/fonts/files/:file for ~30 files (big CJK ones first): cold (first request of each file -> on-demand compression)
 *  and warm, br / gzip / identity, Range, ETag 304.
 */
import { readFileSync } from "node:fs";
import { BASE, download, fontFiles, log, mb, save, sleep, startServer, summarizeDl, withProbes } from "./lib";

const tag = process.argv.includes("--tag") ? process.argv[process.argv.indexOf("--tag") + 1]! : "base";
const out: any = { tag, rows: [] };
const s = await startServer(`fonts-${tag}`);
for (let i = 0; i < 600; i++) { if (process.env.NO_WAIT || readFileSync(s.logFile, "utf8").includes("static assets precompressed")) break; await sleep(500); } // static warm-up would pollute the numbers
const files = fontFiles(30);
const urls = files.map((f) => `${BASE}/api/fonts/files/${f.file}`);
out.files = files.map((f) => ({ ...f, mb: mb(f.size) }));
log(`${files.length} font files, ${mb(files.reduce((a, f) => a + f.size, 0))} MB total, biggest ${mb(files[0]!.size)} MB`);

async function run(name: string, spec: Parameters<typeof download>[0]) {
  const r = await withProbes(s, () => download(spec));
  const sum = summarizeDl(r.value.recs, r.value.wallMs);
  const row = { name, ...sum, health: { p99: +r.health.lat.p99.toFixed(1), max: +r.health.lat.max.toFixed(1), over100: r.health.over100 }, srv: r.server };
  out.rows.push(row);
  log(`${name}: ${sum.throughputMBps}MB/s ttfb p50/p99=${sum.ttfb.p50}/${sum.ttfb.p99} total p50/p95/p99/max=${sum.total.p50}/${sum.total.p95}/${sum.total.p99}/${sum.total.max} err=${sum.errors} ${JSON.stringify(sum.statuses)} enc=${JSON.stringify(sum.encodings)} | health max=${row.health.max} lagMax=${r.server.lagMaxMs} rssPeak=${r.server.rssPeakMB} cpu=${r.server.cpuPctMean}%`);
  return r;
}
await sleep(1500);
// catalog
for (const c of [1, 10, 100, 200]) await run(`catalog c=${c}`, { url: `${BASE}/api/fonts/default`, clients: c, iterations: 3, headers: { "accept-encoding": "br" } });
const cat = await fetch(`${BASE}/api/fonts/default`); out.catalog = { bytes: (await cat.arrayBuffer()).byteLength, cacheControl: cat.headers.get("cache-control"), etag: cat.headers.get("etag"), contentEncoding: cat.headers.get("content-encoding") };
log(`catalog: ${JSON.stringify(out.catalog)}`);
// cold: 30 files, 5 clients each, all at once, br
await run("files COLD br, 30 files x5 clients", { url: urls[0]!, urls, clients: 150, iterations: 1, headers: { "accept-encoding": "br" }, workers: 3 });
await run("files br warm-ish (2nd pass)", { url: urls[0]!, urls, clients: 150, iterations: 1, headers: { "accept-encoding": "br" }, workers: 3 });
await sleep(15_000); // let background brotli finish
await run("files br after 15 s", { url: urls[0]!, urls, clients: 150, iterations: 1, headers: { "accept-encoding": "br" }, workers: 3 });
await run("files gzip", { url: urls[0]!, urls, clients: 150, iterations: 1, headers: { "accept-encoding": "gzip" }, workers: 3 });
await run("files identity", { url: urls[0]!, urls, clients: 150, iterations: 1, headers: { "accept-encoding": "identity" }, workers: 3 });
await run("files Range 0-65535", { url: urls[0]!, urls, clients: 150, iterations: 1, headers: { range: "bytes=0-65535" }, workers: 3 });
await run("files Range open-ended 0- (full slice)", { url: urls[0]!, urls, clients: 60, iterations: 1, headers: { range: "bytes=0-" }, workers: 2 });
// revalidation
const first = await fetch(urls[0]!, { headers: { "accept-encoding": "identity" } }); const etag = first.headers.get("etag")!; await first.arrayBuffer();
out.headers = { etag, cacheControl: first.headers.get("cache-control"), vary: first.headers.get("vary"), acceptRanges: first.headers.get("accept-ranges"), contentLength: first.headers.get("content-length") };
await run("files 304 revalidation", { url: urls[0]!, urls, clients: 150, iterations: 3, headers: { "if-none-match": etag, "accept-encoding": "br" }, workers: 3 });
// correctness of 304 for per-file ETag
const r304 = await fetch(urls[0]!, { headers: { "if-none-match": etag } }); out.headers.status304 = r304.status;
save(`fonts-${tag}`, out);
await s.stop();
