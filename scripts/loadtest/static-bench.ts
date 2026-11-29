/**
 * Part 1: static assets. `bun static-bench.ts cold|warm [--tag name]`
 *  cold: fresh server, waves of 50-100 br clients on the 28 MB wasm while background precompression runs; logs the encoding served per wave.
 *  warm: wait for "static assets precompressed", then {identity,gzip,br} x {wasm, mixed} x concurrency {1,10,50,100,200}.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BASE, REPO, download, log, mb, readProbe, save, sleep, startServer, summarizeDl, summarizeProbe, withProbes } from "./lib";

const mode = process.argv[2] ?? "warm";
const tag = process.argv.includes("--tag") ? process.argv[process.argv.indexOf("--tag") + 1]! : "base";
const dist = join(REPO, "apps/web/dist");
const wasm = readdirSync(join(dist, "assets")).find((f) => /typst_ts_web_compiler_bg.*\.wasm$/.test(f))!;
const assets = readdirSync(join(dist, "assets"));
const mixed = [
  ...assets.filter((f) => /^(WorkspacePage|index|EditorPane|PreviewPane|VersionCompare)-.*\.js$/.test(f)),
  ...assets.filter((f) => /\.(dic|aff)$/.test(f)).slice(0, 4),
  ...assets.filter((f) => /^dist-.*\.js$/.test(f)).slice(0, 10),
  ...readdirSync(join(dist, "typst-fonts")).slice(0, 8).map((f) => `../typst-fonts/${f}`),
  assets.find((f) => /typst_ts_renderer_bg.*\.wasm$/.test(f))!,
].map((f) => `${BASE}/assets/${f}`.replace("/assets/../", "/"));
const wasmUrl = `${BASE}/assets/${wasm}`;
const wasmBytes = Bun.file(join(dist, "assets", wasm)).size;

async function waitPrecompressed(logFile: string, maxMs = 300_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    if (readFileSync(logFile, "utf8").includes("static assets precompressed")) return Date.now() - t0;
    await sleep(500);
  }
  return -1;
}

if (mode === "cold") {
  const out: any = { tag, wasmBytes, waves: [] };
  const s = await startServer(`static-cold-${tag}`);
  const t0 = Date.now();
  // also sample the idle server for 2 s first? no: the point is requests during warm-up. Fire immediately.
  const hpFile = join(s.dataDir, "hp.json");
  const hp = Bun.spawn(["bun", join(import.meta.dir, "health-probe.ts"), "--url", BASE, "--out", hpFile], { stdout: "ignore" });
  const clients = Number(process.env.COLD_CLIENTS ?? 100);
  let brSeen = 0;
  for (let wave = 0; wave < 40 && brSeen < 2; wave++) {
    const w0 = Date.now();
    const r = await download({ url: wasmUrl, clients, headers: { "accept-encoding": "br" } });
    const sum = summarizeDl(r.recs, r.wallMs);
    const ps = summarizeProbe(readProbe(s.probeFile, w0, Date.now()));
    const done = readFileSync(s.logFile, "utf8").includes("static assets precompressed");
    out.waves.push({ wave, tSinceStartS: +((w0 - t0) / 1000).toFixed(1), precompressDone: done, ...sum, srv: ps });
    log(`cold wave ${wave} t=${((w0 - t0) / 1000).toFixed(1)}s enc=${JSON.stringify(sum.encodings)} ttfb p50/p99=${sum.ttfb.p50}/${sum.ttfb.p99} total p50/p99=${sum.total.p50}/${sum.total.p99} errs=${sum.errors} lagMax=${ps.lagMaxMs} rssPeak=${ps.rssPeakMB}MB cpu=${ps.cpuPctMean}%`);
    if (sum.encodings["br"] === sum.requests) brSeen++;
    await sleep(1000);
  }
  out.precompressedAfterMs = await waitPrecompressed(s.logFile, 150_000);
  hp.kill("SIGTERM"); await hp.exited;
  out.health = JSON.parse(readFileSync(hpFile, "utf8"));
  out.server = summarizeProbe(readProbe(s.probeFile));
  out.timeline = readProbe(s.probeFile).map((p) => ({ t: +((p.t - t0) / 1000).toFixed(0), lagMax: p.lagMax, rssMB: mb(p.rss), cpu: p.cpuPct }));
  out.log = readFileSync(s.logFile, "utf8").split("\n").filter((l) => /precompress|fonts: font/.test(l)).map((l) => l.slice(0, 200));
  save(`static-cold-${tag}`, out);
  await s.stop();
} else {
  const s = await startServer(`static-warm-${tag}`);
  const warmMs = await waitPrecompressed(s.logFile);
  log(`precompression finished after ${warmMs} ms`);
  const idle = summarizeProbe(readProbe(s.probeFile, Date.now() - 3000));
  const rows: any[] = [];
  const levels = (process.env.LEVELS ?? "1,10,50,100,200").split(",").map(Number);
  const encs = (process.env.ENCS ?? "br,gzip,identity").split(",");
  for (const target of ["wasm", "mixed"] as const) {
    for (const enc of encs) {
      for (const c of levels) {
        const reps = c >= 100 ? 2 : 1;
        for (let rep = 0; rep < reps; rep++) {
          const headers: Record<string, string> = { "accept-encoding": enc };
          const spec = target === "wasm" ? { url: wasmUrl, clients: c, headers } : { url: mixed[0]!, urls: mixed, clients: c, iterations: 12, headers };
          const r = await withProbes(s, () => download(spec));
          const sum = summarizeDl(r.value.recs, r.value.wallMs);
          const row = { target, enc, clients: c, rep, ...sum, health: { p50: +r.health.lat.p50.toFixed(1), p99: +r.health.lat.p99.toFixed(1), max: +r.health.lat.max.toFixed(1), n: r.health.n, errors: r.health.errors, over100: r.health.over100, selfDriftMax: +r.health.selfDrift.max.toFixed(1) }, srv: r.server, clientDriftMax: Math.max(...r.value.workerDrift) };
          rows.push(row);
          log(`${target} ${enc} c=${c}#${rep}: ${sum.throughputMBps}MB/s ttfb50/99=${sum.ttfb.p50}/${sum.ttfb.p99} total50/95/99=${sum.total.p50}/${sum.total.p95}/${sum.total.p99} err=${sum.errors} mism=${sum.lenMismatch} | health p99=${row.health.p99} max=${row.health.max} | srv lagMax=${r.server.lagMaxMs} rssPeak=${r.server.rssPeakMB} cpu=${r.server.cpuPctMean}%`);
        }
      }
    }
  }
  save(`static-warm-${tag}`, { tag, wasmBytes, warmMs, idle, rows });
  await s.stop();
}
