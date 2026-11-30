/**
 * Part 3: assets over REST + S3 proxy. `bun assets-bench.ts [--tag base] [--skip-upload] [--long]`
 *  A upload 50 assets of mixed sizes (10 KB .. 99 MB) with 8 concurrent uploaders (raw PUT like the web client)
 *  B 100 concurrent full + Range downloads (assets and /blobs/:sha256)
 *  C RSS vs number of in-flight THROTTLED downloads (N = 10/50/100/200), for S3 proxy, wasm br (cached buffer), wasm identity (Bun.file) and Range
 *  D slow clients must not block a fast one
 *  E aborted downloads release the S3 stream (fds, connections to :9000, RSS)
 *  F (--long) a throttled download that takes > idleTimeout (120 s) but keeps making progress survives
 */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { BASE, createProject, download, log, mb, putAsset, q, randomBytes, readProbe, save, sleep, startServer, stats, summarizeDl, summarizeProbe, withProbes, type Server } from "./lib";

const arg = (n: string, d: string) => (process.argv.includes(`--${n}`) ? process.argv[process.argv.indexOf(`--${n}`) + 1]! : d);
const tag = arg("tag", "base");
const out: any = { tag };
const MiB = 1024 * 1024;

async function lsofCount(pid: number, filter: string) {
  if (!pid) return -1; // (docker mode: fds come from the in-server probe instead)
  const p = Bun.spawn(["lsof", "-nP", "-p", String(pid), "-i"], { stdout: "pipe", stderr: "ignore" });
  const txt = await new Response(p.stdout).text();
  return txt.split("\n").filter((l) => l.includes(filter)).length;
}
async function waitPrecompressed(logFile: string) { for (let i = 0; i < 600; i++) { if (readFileSync(logFile, "utf8").includes("static assets precompressed")) return; await sleep(500); } }

const s = await startServer(`assets-${tag}`);
await waitPrecompressed(s.logFile);
await sleep(2000);
const WASM_URL_NAME = readdirSync(join(process.env.WEB_DIST_DIR!, "assets")).find((f) => /typst_ts_web_compiler_bg.*\.wasm$/.test(f))!; void WASM_URL_NAME;
const base0 = summarizeProbe(readProbe(s.probeFile, Date.now() - 2500));
out.idleBaseline = base0;
log(`idle baseline rss=${base0.rssPeakMB}MB fds=${base0.fdsEnd}`);

// ------------------------------------------------------------------ A: uploads
const projects = [] as { id: string }[];
for (let i = 0; i < 3; i++) projects.push(await createProject(`lt-assets-${i}`, "blank"));
type A = { project: string; path: string; size: number; hash?: string };
const plan: A[] = [];
const sizes: number[] = [
  ...Array.from({ length: 20 }, (_, i) => 10_000 + i * 4_700),          // 10..100 KB
  ...Array.from({ length: 15 }, (_, i) => 500_000 + i * 330_000),       // 0.5..5 MB
  ...Array.from({ length: 10 }, (_, i) => 8 * MiB + i * 1.3 * MiB),     // 8..20 MB
  35 * MiB, 40 * MiB, 45 * MiB, 50 * MiB,
  99 * MiB,                                                            // near MAX_ASSET_BYTES (100 MiB)
].map(Math.floor);
sizes.forEach((size, i) => plan.push({ project: projects[i % 3]!.id, path: `assets/f${i}-${Math.round(size / 1024)}k.bin`, size }));
if (!process.argv.includes("--skip-upload")) {
  const lat: { size: number; ms: number; ok: boolean; err?: string }[] = [];
  const queue = [...plan].sort(() => Math.random() - 0.5);
  const r = await withProbes(s, async () => {
    await Promise.all(Array.from({ length: 8 }, async () => {
      for (let a = queue.shift(); a; a = queue.shift()) {
        const data = randomBytes(a.size);
        a.hash = createHash("sha256").update(data).digest("hex");
        const t0 = performance.now();
        try { await putAsset(a.project, a.path, data); lat.push({ size: a.size, ms: performance.now() - t0, ok: true }); }
        catch (e) { lat.push({ size: a.size, ms: performance.now() - t0, ok: false, err: String(e).slice(0, 120) }); }
      }
    }));
  });
  out.upload = { count: plan.length, totalMB: mb(plan.reduce((a, p) => a + p.size, 0)), failed: lat.filter((l) => !l.ok).length, failures: lat.filter((l) => !l.ok).map((l) => l.err).slice(0, 3),
    bySize: { small: stats(lat.filter((l) => l.size < 1e6).map((l) => l.ms)), medium: stats(lat.filter((l) => l.size >= 1e6 && l.size < 25e6).map((l) => l.ms)), large: stats(lat.filter((l) => l.size >= 25e6).map((l) => l.ms)) },
    wallS: +(r.ms / 1000).toFixed(1), health: r.health && { p50: r.health.lat.p50, p99: r.health.lat.p99, max: r.health.lat.max, over100: r.health.over100 }, srv: r.server };
  log(`upload: ${JSON.stringify(out.upload)}`);
  // multipart variant for a few
  const form = new FormData(); form.set("file", new File([randomBytes(5 * MiB)], "m.bin"));
  const t0 = performance.now(); const mr = await fetch(`${BASE}/api/projects/${projects[0]!.id}/assets/assets/multipart.bin`, { method: "PUT", body: form });
  out.multipart5MiB = { status: mr.status, ms: Math.round(performance.now() - t0) };
  await sleep(1500);
}
const tree = new Map<string, { path: string; size: number; project: string }[]>();
const assetUrls = plan.map((a) => ({ ...a, url: `${BASE}/api/projects/${a.project}/assets/${a.path}` }));

// ------------------------------------------------------------------ B: 100 concurrent downloads
{
  const small = assetUrls.filter((a) => a.size < 25 * MiB);
  const rows: any[] = [];
  for (const [name, spec] of [
    ["full", { url: small[0]!.url, urls: small.map((a) => a.url), clients: 100, iterations: 3 }],
    ["range-0-1MiB", { url: small[0]!.url, urls: small.map((a) => a.url), clients: 100, iterations: 3, headers: { range: "bytes=0-1048575" } }],
    ["range-open-ended", { url: small[0]!.url, urls: small.filter((a) => a.size > 8 * MiB).map((a) => a.url), clients: 100, iterations: 1, headers: { range: "bytes=1000-" } }],
    ["blobs-by-hash", { url: "", urls: assetUrls.filter((a) => a.size < 25 * MiB).map((a) => `${BASE}/api/projects/${a.project}/blobs/${a.hash}`), clients: 100, iterations: 2 }],
    ["304-revalidate", { url: small[0]!.url, urls: small.map((a) => a.url), clients: 100, iterations: 3, headers: { "if-none-match": '"x"' } }],
  ] as const) {
    const r = await withProbes(s, () => download(spec as any));
    const sum = summarizeDl(r.value.recs, r.value.wallMs);
    rows.push({ name, ...sum, health: { p99: r.health.lat.p99, max: r.health.lat.max }, srv: r.server });
    log(`B ${name}: ${sum.throughputMBps}MB/s total p50/p95/p99=${sum.total.p50}/${sum.total.p95}/${sum.total.p99} ttfb p99=${sum.ttfb.p99} err=${sum.errors} mism=${sum.lenMismatch} ${JSON.stringify(sum.statuses)} | health max=${r.health.lat.max.toFixed(0)} srv lagMax=${r.server.lagMaxMs} rssPeak=${r.server.rssPeakMB}`);
  }
  out.downloads = rows;
}

// ------------------------------------------------------------------ C: memory vs in-flight throttled downloads
async function hold(name: string, url: string, n: number, bps: number, holdMs: number, headers: Record<string, string> = {}) {
  await sleep(1500);
  const pre = summarizeProbe(readProbe(s.probeFile, Date.now() - 2000));
  const t0 = Date.now();
  const r = await withProbes(s, () => download({ url, clients: n, throttleBps: bps, timeoutMs: holdMs, headers, workers: 3 }));
  const during = readProbe(s.probeFile, t0 + 1500, t0 + holdMs);
  await sleep(4000);
  const post = summarizeProbe(readProbe(s.probeFile, Date.now() - 2500));
  const statusOk = r.value.recs.filter((x) => x.status === 200 || x.status === 206).length;
  const row = { name, inflight: n, bpsPerClient: bps, statusOk, errsNotTimeout: r.value.recs.filter((x) => x.err && x.err !== "timeout").length,
    rssBeforeMB: pre.rssEndMB, rssHoldPeakMB: Math.max(...during.map((p) => mb(p.rss))), rssHoldMedianMB: mb(q(during.map((p) => p.rss), 50)), rssAfterMB: post.rssEndMB,
    rssGrowthPerClientMB: +((Math.max(...during.map((p) => mb(p.rss))) - pre.rssEndMB) / n).toFixed(2), arrayBuffersPeakMB: mb(Math.max(...during.map((p) => p.arrayBuffers))), fdsPeak: Math.max(...during.map((p) => p.fds)), fdsAfter: post.fdsEnd,
    lagMaxMs: r.server.lagMaxMs, healthMax: r.health.lat.max };
  log(`C ${name} N=${n}: ${JSON.stringify(row)}`);
  return row;
}
{
  const big = assetUrls.find((a) => a.size > 15 * MiB && a.size < 25 * MiB)!;   // ~20 MiB from S3
  const dist = process.env.WEB_DIST_DIR!;
  const wasm = readdirSync(join(dist, "assets")).find((f) => /typst_ts_web_compiler_bg.*\.wasm$/.test(f))!;
  const wasmUrl = `${BASE}/assets/${wasm}`;
  const rows: any[] = [];
  const levels = (process.env.HOLD_LEVELS ?? "10,50,100,200").split(",").map(Number);
  for (const n of levels) rows.push(await hold("s3-proxy-20MiB", big.url, n, 200_000, 12_000));
  for (const n of levels) rows.push(await hold("wasm-br-cached", wasmUrl, n, 200_000, 12_000, { "accept-encoding": "br" }));
  for (const n of levels) rows.push(await hold("wasm-identity-file", wasmUrl, n, 200_000, 12_000, { "accept-encoding": "identity" }));
  for (const n of [10, 50]) rows.push(await hold("wasm-range-open", wasmUrl, n, 200_000, 12_000, { range: "bytes=0-" }));
  for (const n of [10, 50]) rows.push(await hold("s3-range-open", big.url, n, 200_000, 12_000, { range: "bytes=0-" }));
  out.memory = rows;
}

// ------------------------------------------------------------------ D: slow clients do not block a fast one
{
  const big = assetUrls.find((a) => a.size > 15 * MiB && a.size < 25 * MiB)!;
  const slow = download({ url: big.url, clients: 50, throttleBps: 50_000, timeoutMs: 15_000, workers: 2 });
  await sleep(2500);
  const fastSolo = await withProbes(s, () => download({ url: big.url, clients: 5, workers: 1 }));
  await slow;
  const fastSum = summarizeDl(fastSolo.value.recs, fastSolo.value.wallMs);
  out.slowClients = { fast5ClientsTotalMs: fastSum.total, health: fastSolo.health && { p99: fastSolo.health.lat.p99, max: fastSolo.health.lat.max }, srv: fastSolo.server };
  const ref = await withProbes(s, () => download({ url: big.url, clients: 5, workers: 1 }));
  out.slowClients.referenceNoSlowTotalMs = summarizeDl(ref.value.recs, ref.value.wallMs).total;
  log(`D fast clients with 50 slow readers: ${JSON.stringify(out.slowClients.fast5ClientsTotalMs)} vs without ${JSON.stringify(out.slowClients.referenceNoSlowTotalMs)}`);
}

// ------------------------------------------------------------------ E: aborts
{
  const big = assetUrls.find((a) => a.size > 15 * MiB && a.size < 25 * MiB)!;
  await sleep(3000);
  const before = { fds: summarizeProbe(readProbe(s.probeFile, Date.now() - 2500)).fdsEnd, rss: summarizeProbe(readProbe(s.probeFile, Date.now() - 2500)).rssEndMB, s3Conns: await lsofCount(s.pid, ":9000"), clientConns: await lsofCount(s.pid, ":3500") };
  const rounds: any[] = [];
  for (let k = 0; k < 4; k++) {
    const r = await download({ url: big.url, clients: 200, abortAfterBytes: 1 * MiB, workers: 3, timeoutMs: 30_000 });
    await sleep(3000);
    const p = summarizeProbe(readProbe(s.probeFile, Date.now() - 2500));
    rounds.push({ round: k, aborted: r.recs.filter((x) => x.aborted).length, errs: r.recs.filter((x) => x.err).length, fds: p.fdsEnd, rssMB: p.rssEndMB, s3Conns: await lsofCount(s.pid, ":9000"), clientConns: await lsofCount(s.pid, ":3500") });
  }
  await sleep(10_000);
  const p = summarizeProbe(readProbe(s.probeFile, Date.now() - 2500));
  out.aborts = { before, rounds, after10s: { fds: p.fdsEnd, rssMB: p.rssEndMB, s3Conns: await lsofCount(s.pid, ":9000"), clientConns: await lsofCount(s.pid, ":3500") } };
  log(`E aborts: ${JSON.stringify(out.aborts)}`);
}

// ------------------------------------------------------------------ F: long slow download (idleTimeout 120 s)
if (process.argv.includes("--long")) {
  const big = assetUrls.find((a) => a.size > 12 * MiB && a.size < 25 * MiB)!;
  const bps = Math.floor(big.size / 140);
  const r = await download({ url: big.url, clients: 1, throttleBps: bps, timeoutMs: 200_000 });
  out.longSlow = { size: big.size, bps, rec: r.recs[0] };
  log(`F long slow download: ${JSON.stringify(r.recs[0])}`);
}

// ------------------------------------------------------------------ cleanup
for (const p of projects) await fetch(`${BASE}/api/projects/${p.id}`, { method: "DELETE" });
save(`assets-${tag}`, out);
await s.stop();
