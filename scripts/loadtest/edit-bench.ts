/**
 * Part 4: editing under download load. `bun edit-bench.ts [--tag base] [--clients 20] [--phase-s 25] [--cold]`
 * N websocket (Yjs) clients type tokens into 3 projects (round-robin) while 100-200 downloaders hammer wasm / fonts / assets.
 * Latency = same-process clock difference between the insert on client A and the arrival at every other client of the same project.
 */
import * as Y from "yjs";
import { readFileSync } from "node:fs";
import { BASE, createProject, download, fontFiles, log, mb, putAsset, putText, q, randomBytes, readProbe, save, sleep, startServer, stats, summarizeDl, summarizeProbe, typstBody, withProbes } from "./lib";
import { YClient } from "./yclient";
import { typing } from "./typing";
import { readdirSync } from "node:fs";
import { join } from "node:path";

const arg = (n: string, d: string) => (process.argv.includes(`--${n}`) ? process.argv[process.argv.indexOf(`--${n}`) + 1]! : d);
const tag = arg("tag", "base");
const N = Number(arg("clients", "20"));
const PHASE_S = Number(arg("phase-s", "25"));
const COLD = process.argv.includes("--cold");
const only = arg("phases", "");

async function waitPrecompressed(logFile: string) {
  for (let i = 0; i < 600; i++) { if (readFileSync(logFile, "utf8").includes("static assets precompressed")) return; await sleep(500); }
}

const s = await startServer(`edit-${COLD ? "cold-" : ""}${tag}`);
if (!COLD) { log("waiting for background precompression..."); await waitPrecompressed(s.logFile); }
// ---- fixtures: 3 projects (report template, big main.typ), images, a CJK-ish usage, one 20 MB asset
const projects = [] as { id: string }[];
for (let i = 0; i < 3; i++) projects.push(await createProject(`lt-edit-${i}`, "report"));
for (const p of projects) await putText(p.id, "main.typ", typstBody(150_000));
const assetUrls: string[] = [];
for (let i = 0; i < 3; i++) for (const [n, size] of [["a.jpg", 300_000], ["b.png", 2_000_000], ["c.bin", 20_000_000]] as const) {
  const path = `assets/${i}-${n}`;
  await putAsset(projects[i]!.id, path, randomBytes(size), "application/octet-stream");
  assetUrls.push(`${BASE}/api/projects/${projects[i]!.id}/assets/${path}`);
}
const fonts = fontFiles(30).map((f) => `${BASE}/api/fonts/files/${f.file}`);
const dist = process.env.WEB_DIST_DIR!;
const wasm = readdirSync(join(dist, "assets")).find((f) => /typst_ts_web_compiler_bg.*\.wasm$/.test(f))!;
const wasmUrl = `${BASE}/assets/${wasm}`;
const jsUrls = readdirSync(join(dist, "assets")).filter((f) => /\.(js|dic)$/.test(f)).map((f) => `${BASE}/assets/${f}`);

// ---- connect N editors
const clients: YClient[] = [];
await Promise.all(Array.from({ length: N }, async (_, i) => { const c = new YClient(BASE, projects[i % 3]!.id, `lt-${i}`); await c.connect(); clients[i] = c; }));
log(`${N} editors connected; connect ms p50/max =`, stats(clients.map((c) => c.openedAt)).p50, stats(clients.map((c) => c.openedAt)).max);

type Phase = { name: string; load: () => Promise<unknown> | null };
const dur = PHASE_S * 1000;
const phases: Phase[] = [
  { name: "idle", load: () => null },
  { name: "wasm-br-200", load: () => download({ url: wasmUrl, clients: 200, headers: { "accept-encoding": "br" }, durationMs: dur - 2000, workers: 4 }) },
  { name: "wasm-identity-200", load: () => download({ url: wasmUrl, clients: 200, headers: { "accept-encoding": "identity" }, durationMs: dur - 2000, workers: 4 }) },
  { name: "fontpack-100", load: () => download({ url: fonts[0]!, urls: fonts, clients: 100, headers: { "accept-encoding": "br" }, durationMs: dur - 2000, workers: 3 }) },
  { name: "assets-100", load: () => download({ url: assetUrls[0]!, urls: assetUrls, clients: 100, durationMs: dur - 2000, workers: 3 }) },
  { name: "mixed-all-200", load: () => Promise.all([
    download({ url: wasmUrl, clients: 60, headers: { "accept-encoding": "br" }, durationMs: dur - 2000, workers: 2 }),
    download({ url: wasmUrl, clients: 20, headers: { "accept-encoding": "identity" }, durationMs: dur - 2000, workers: 1 }),
    download({ url: fonts[0]!, urls: fonts, clients: 40, headers: { "accept-encoding": "br" }, durationMs: dur - 2000, workers: 1 }),
    download({ url: assetUrls[0]!, urls: assetUrls, clients: 40, durationMs: dur - 2000, workers: 1 }),
    download({ url: jsUrls[0]!, urls: jsUrls, clients: 40, headers: { "accept-encoding": "br" }, durationMs: dur - 2000, workers: 1 }),
  ]) },
];
// "shaped": the same downloads but every client reads at a fixed rate, so the AGGREGATE is what a real NIC could carry
// (200 clients x 625 KB/s = 125 MB/s = 1 Gbit/s; x 6.25 MB/s = 1.25 GB/s = 10 Gbit/s). Loopback has no such limit.
const shaped = (gbit: number, name: string, mk: (bps: number, n: number) => Promise<unknown>): Phase => ({ name: `${name}-shaped-${gbit}gbit`, load: () => mk(Math.floor((gbit * 125e6) / 200), 200) });
for (const n of [2, 3, 4, 5, 6]) phases.push({ name: `idle${n}`, load: () => null }); // consecutive idle phases: does the edit RTT grow with the number of edits the doc has seen?
phases.push(
  shaped(1, "wasm-br", (bps, n) => download({ url: wasmUrl, clients: n, headers: { "accept-encoding": "br" }, throttleBps: bps, durationMs: dur - 2000, timeoutMs: dur - 2000, workers: 4 })),
  shaped(1, "wasm-identity", (bps, n) => download({ url: wasmUrl, clients: n, headers: { "accept-encoding": "identity" }, throttleBps: bps, durationMs: dur - 2000, timeoutMs: dur - 2000, workers: 4 })),
  shaped(1, "assets", (bps, n) => download({ url: assetUrls[2]!, urls: assetUrls, clients: n, throttleBps: bps, durationMs: dur - 2000, timeoutMs: dur - 2000, workers: 4 })),
  shaped(10, "wasm-br", (bps, n) => download({ url: wasmUrl, clients: n, headers: { "accept-encoding": "br" }, throttleBps: bps, durationMs: dur - 2000, timeoutMs: dur - 2000, workers: 4 })),
  shaped(10, "wasm-identity", (bps, n) => download({ url: wasmUrl, clients: n, headers: { "accept-encoding": "identity" }, throttleBps: bps, durationMs: dur - 2000, timeoutMs: dur - 2000, workers: 4 })),
  shaped(10, "assets", (bps, n) => download({ url: assetUrls[2]!, urls: assetUrls, clients: n, throttleBps: bps, durationMs: dur - 2000, timeoutMs: dur - 2000, workers: 4 })),
);
if (!COLD) { log("warm-up typing (8 s, not measured: lets JIT / page-cache / VM writeback after the fixture upload settle)"); await typing(clients, 8000); await sleep(1000); }
const out: any = { tag, cold: COLD, clients: N, phaseSeconds: PHASE_S, phases: [] };
for (const ph of COLD ? [phases[1]!, phases[0]!] : phases) {
  if (only && !only.split(",").includes(ph.name)) continue;
  log(`phase ${ph.name}`);
  const r = await withProbes(s, async () => {
    const p = ph.load();
    const typed = await typing(clients, dur);
    const dl = p ? await p : null;
    return { typed, dl };
  });
  const dlSum = r.value.dl ? (Array.isArray(r.value.dl) ? (r.value.dl as any[]).map((d) => summarizeDl(d.recs, d.wallMs)) : [summarizeDl((r.value.dl as any).recs, (r.value.dl as any).wallMs)]) : null;
  const row = { phase: ph.name, edit: r.value.typed, downloads: dlSum && { requests: dlSum.reduce((a, d) => a + d.requests, 0), errors: dlSum.reduce((a, d) => a + d.errors, 0), mbps: dlSum.reduce((a, d) => a + d.throughputMBps, 0), ttfbP99: Math.max(...dlSum.map((d) => d.ttfb.p99)) }, health: r.health && { p50: +r.health.lat.p50.toFixed(1), p99: +r.health.lat.p99.toFixed(1), max: +r.health.lat.max.toFixed(1), over100: r.health.over100, errors: r.health.errors }, srv: r.server };
  out.phases.push(row);
  log(`  edit lat p50/p95/p99/max=${row.edit.lat.p50}/${row.edit.lat.p95}/${row.edit.lat.p99}/${row.edit.lat.max} ms  awareness p50/p99=${row.edit.awareness.p50}/${row.edit.awareness.p99}  lost=${row.edit.lost}/${row.edit.expectedDeliveries} closed=${row.edit.closed} | health p99/max=${row.health?.p99}/${row.health?.max} | srv lagMax=${row.srv.lagMaxMs} rssPeak=${row.srv.rssPeakMB} cpu=${row.srv.cpuPctMean}% | dl ${JSON.stringify(row.downloads)}`);
}
clients.forEach((c) => c.close());
for (const p of projects) await fetch(`${BASE}/api/projects/${p.id}`, { method: "DELETE" }).catch(() => {});
save(`edit-${COLD ? "cold-" : ""}${tag}`, out);
await s.stop();
