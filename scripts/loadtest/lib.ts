/**
 * Shared helpers for the load-test scripts (standalone, not a workspace package: `cd scripts/loadtest && bun install` once).
 * Everything runs against a PRIVATE server on :3500 that the scripts start themselves (never :3000 / :5173 / :9000).
 * Environment: S3_ENDPOINT/S3_BUCKET/S3_ACCESS_KEY_ID/S3_SECRET_ACCESS_KEY (a throw-away bucket: the server creates it), AUTH_MODE=none,
 * TYPST_BIN, TINYMIST_BIN, FONT_DIR, WEB_DIST_DIR (a built apps/web/dist).  Optional: LT_SRC=<other checkout> (before/after),
 * LT_DOCKER=1 [LT_DOCKER_CPUS=4 LT_DOCKER_FONTS=<font dir>] runs the server in a Linux container (see startDockerServer),
 * LT_RUN_DIR / LT_RESULTS_DIR for logs and JSON output.
 *
 *   static-bench.ts cold|warm     wasm/js/dictionaries/fonts x br|gzip|identity x 1..200 clients, cold-start window
 *   fonts-bench.ts                /api/fonts/default + 30 font files, Range, ETag
 *   assets-bench.ts [--long]      upload 50 assets (10 KB..99 MiB), 100 concurrent downloads, RSS vs in-flight throttled readers, aborts, idleTimeout
 *   edit-bench.ts [--cold] [--phases a,b]   20 Yjs editors typing while 100-200 clients download (closed loop on loopback, or "shaped" to 1/10 Gbit)
 *   compile-lsp-bench.ts [--only compile,lsp,mixed,bigproj]   compile queue, 10/25/50 tinymist sessions, editing during both, big projects
 *   compile-overload.ts           300 distinct compile jobs; clients that disconnect
 *   browser-bench.ts [--n 10,30] [--throttle none,20mbit] [--cache-test]   Playwright (chromium); --cache-test uses one persistent profile
 *   micro-bench.ts                synchronous work in the request path (in-process)
 *   reqrate-bench.ts / zip-bench.ts / ws-slow-bench.ts / verify-wire.ts   per-request overhead, big ZIP import/export, stalled websocket peers, byte-exact wire checks
 *
 * Measurement: preload-probe.ts (bun --preload, no server change) logs event-loop lag/RSS/CPU/fds once a second; health-probe.ts is a separate
 * process polling /api/health every 50 ms; downloads run in dl-worker.ts processes (drained, never stored); throttled/aborting readers use a raw TCP
 * client so backpressure is real; edit latency = same-process clock difference between an insert on client A and its arrival on client B (typing.ts).
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const HERE = import.meta.dir;
export const REPO = resolve(HERE, "../..");
export const RUN_DIR = process.env.LT_RUN_DIR ?? resolve(REPO, "../run");
export const RESULTS_DIR = process.env.LT_RESULTS_DIR ?? resolve(REPO, "../results");
mkdirSync(RUN_DIR, { recursive: true });
mkdirSync(RESULTS_DIR, { recursive: true });
export const PORT = Number(process.env.PORT ?? 3500);
if (PORT === 3000 || PORT === 5173 || PORT === 9000) throw new Error(`refusing to run against port ${PORT} (developer stack)`);
export const BASE = `http://localhost:${PORT}`;

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export const q = (a: number[], p: number) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]!;
};
export const stats = (a: number[]) => ({ n: a.length, p50: +q(a, 50).toFixed(1), p95: +q(a, 95).toFixed(1), p99: +q(a, 99).toFixed(1), max: +(a.length ? Math.max(...a) : 0).toFixed(1), mean: +(a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0).toFixed(1) });
export const mb = (n: number) => +(n / 1024 / 1024).toFixed(1);

export interface Server { pid: number; name: string; probeFile: string; logFile: string; dataDir: string; stop(): Promise<void>; startedAt: number }

/**
 * LT_DOCKER=1: run the server inside a throw-away Linux container (image oven/bun:1-slim, name lt-linux-bench) instead of on the host.
 * Production is Linux (Bun uses sendfile and different socket buffering there), so macOS-only numbers can mislead. The container gets
 * a copy of the server source (`docker cp`), the web dist and an empty font dir; S3 is the host MinIO via host.docker.internal.
 * The container is never reused for anything else and is removed by `bun docker-cleanup.ts`.
 */
const CN = "lt-linux-bench";
async function sh(cmd: string[], ok = false) { const p = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" }); const [o, e] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]); await p.exited; if (p.exitCode !== 0 && !ok) throw new Error(`${cmd.join(" ")} -> ${e.slice(0, 300)}`); return o.trim(); }
async function startDockerServer(name: string, src: string, dist: string, extraEnv: Record<string, string>): Promise<Server> {
  const outDir = join(RUN_DIR, "docker-out"); mkdirSync(outDir, { recursive: true });
  const exists = await sh(["docker", "ps", "-a", "--filter", `name=^${CN}$`, "--format", "{{.Names}}"], true);
  if (!exists) {
    await sh(["docker", "run", "-d", "--name", CN, "--cpus", "6", "--memory", "8g", "-p", `${PORT}:${PORT}`, "-v", `${outDir}:/out`, "--entrypoint", "sleep", "oven/bun:1-slim", "infinity"]);
    await sh(["docker", "exec", CN, "mkdir", "-p", "/app/apps", "/app/packages", "/data"]);
    for (const f of ["package.json", "bun.lock", "tsconfig.base.json"]) await sh(["docker", "cp", join(REPO, f), `${CN}:/app/${f}`]);
    await sh(["docker", "exec", CN, "mkdir", "-p", "/app/packages/shared"]);
    await sh(["docker", "cp", join(REPO, "packages/shared/package.json"), `${CN}:/app/packages/shared/package.json`]);
    await sh(["docker", "cp", join(REPO, "packages/shared/src"), `${CN}:/app/packages/shared/src`]);
    await sh(["docker", "exec", CN, "mkdir", "-p", "/app/apps/server"]);
    await sh(["docker", "cp", join(REPO, "apps/server/package.json"), `${CN}:/app/apps/server/package.json`]);
    await sh(["docker", "cp", join(REPO, "apps/web/package.json"), `${CN}:/tmp/webpkg.json`]);
    await sh(["docker", "exec", CN, "sh", "-c", "mkdir -p /app/apps/web && mv /tmp/webpkg.json /app/apps/web/package.json && cd /app && bun install --production --frozen-lockfile --filter @typst-collab/server 2>&1 | tail -2"]);
    await sh(["docker", "cp", join(HERE, "preload-probe.ts"), `${CN}:/app/preload-probe.ts`]);
  }
  await sh(["docker", "start", CN], true);
  const fontsHere = !!process.env.LT_DOCKER_FONTS && (await sh(["docker", "exec", CN, "sh", "-c", "test -d /fonts && echo yes"], true)) === "yes";
  if (process.env.LT_DOCKER_FONTS && !fontsHere) await sh(["docker", "cp", process.env.LT_DOCKER_FONTS, `${CN}:/fonts`]); // LT_DOCKER_FONTS=<host font dir>: the pack is then served from /fonts
  await sh(["docker", "update", "--cpus", process.env.LT_DOCKER_CPUS ?? "4", "--memory", "8g", "--memory-swap", "8g", CN]);
  // refresh sources from `src` every start (fix variants)
  await sh(["docker", "exec", CN, "rm", "-rf", "/app/apps/server/src", "/app/dist", "/data/*"], true);
  await sh(["docker", "cp", join(src, "apps/server/src"), `${CN}:/app/apps/server/src`]);
  await sh(["docker", "cp", dist, `${CN}:/app/dist`]);
  await sh(["docker", "exec", CN, "sh", "-c", "rm -rf /data/* /tmp/lt-*"], true);
  const probeFile = join(outDir, `${name}.probe.jsonl`), logFile = join(outDir, `${name}.log`);
  rmSync(probeFile, { force: true }); rmSync(logFile, { force: true });
  const env = { PORT: String(PORT), DATA_DIR: "/data", LT_PROBE_OUT: `/out/${name}.probe.jsonl`, WEB_DIST_DIR: "/app/dist", FONT_DIR: process.env.LT_DOCKER_FONTS ? "/fonts" : "", AUTH_MODE: "none", S3_ENDPOINT: "http://host.docker.internal:9000",
    S3_REGION: process.env.S3_REGION!, S3_BUCKET: process.env.S3_BUCKET!, S3_ACCESS_KEY_ID: process.env.S3_ACCESS_KEY_ID!, S3_SECRET_ACCESS_KEY: process.env.S3_SECRET_ACCESS_KEY!, S3_FORCE_PATH_STYLE: "true", ...Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(LT_BR_MODE|LT_ID_MODE|LT_S3_SLICE|LSP_|COMPILE_|LOG_)/.test(k)) as [string, string][]), ...extraEnv };
  const envArgs = Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
  await sh(["docker", "exec", "-d", ...envArgs, CN, "sh", "-c", `echo $$ > /tmp/server.pid; cd /app/apps/server && exec bun --preload /app/preload-probe.ts src/index.ts > /out/${name}.log 2>&1`]);
  const t0 = Date.now();
  for (;;) {
    try { const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(500) }); if (r.ok) break; } catch {}
    if (Date.now() - t0 > 60_000) throw new Error("docker server did not start; see " + logFile);
    await sleep(100);
  }
  return {
    pid: 0, name, probeFile, logFile, dataDir: "/data", startedAt: t0,
    async stop() { await sh(["docker", "exec", CN, "sh", "-c", "kill -TERM $(cat /tmp/server.pid) 2>/dev/null; sleep 1; kill -KILL $(cat /tmp/server.pid) 2>/dev/null; true"], true); await sleep(800); },
  };
}

/** Start apps/server from `srcDir` (default: the clone) with the in-server probe preloaded. */
export async function startServer(name: string, o: { srcDir?: string; env?: Record<string, string>; keepData?: boolean; waitMs?: number } = {}): Promise<Server> {
  const src = o.srcDir ?? process.env.LT_SRC ?? REPO;
  if (process.env.LT_DOCKER) return startDockerServer(name, src, process.env.WEB_DIST_DIR!, o.env ?? {});
  const dataDir = join(RUN_DIR, `${name}-data`);
  if (!o.keepData) rmSync(dataDir, { recursive: true, force: true });
  mkdirSync(dataDir, { recursive: true });
  const probeFile = join(RUN_DIR, `${name}.probe.jsonl`);
  const logFile = join(RUN_DIR, `${name}.log`);
  rmSync(probeFile, { force: true });
  writeFileSync(logFile, "");
  const env = { ...process.env, PORT: String(PORT), DATA_DIR: dataDir, LT_PROBE_OUT: probeFile, ...o.env } as Record<string, string>;
  const proc = Bun.spawn(["bun", "--preload", join(HERE, "preload-probe.ts"), join(src, "apps/server/src/index.ts")], {
    cwd: join(src, "apps/server"), env, stdout: Bun.file(logFile), stderr: Bun.file(logFile),
  });
  const t0 = Date.now();
  for (;;) {
    if (proc.exitCode !== null) throw new Error(`server exited early (code ${proc.exitCode}); see ${logFile}`);
    try { const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(500) }); if (r.ok) break; } catch {}
    if (Date.now() - t0 > (o.waitMs ?? 60_000)) { proc.kill(); throw new Error("server did not start"); }
    await sleep(50);
  }
  const pid = proc.pid;
  return {
    pid, name, probeFile, logFile, dataDir, startedAt: t0,
    async stop() {
      try { process.kill(pid, "SIGTERM"); } catch {}
      const t = Date.now();
      while (proc.exitCode === null && Date.now() - t < 15_000) await sleep(100);
      if (proc.exitCode === null) { try { process.kill(pid, "SIGKILL"); } catch {} }
    },
  };
}

export interface ProbeSample { t: number; lagMax: number; lagP50: number; lagP99: number; ticks: number; stalls50: number; rss: number; heapUsed: number; external: number; arrayBuffers: number; cpuPct: number; fds: number }
export function readProbe(file: string, from = 0, to = Infinity): ProbeSample[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as ProbeSample).filter((s) => s.t >= from && s.t <= to);
}
export function summarizeProbe(samples: ProbeSample[]) {
  if (!samples.length) return { windows: 0 };
  return {
    windows: samples.length,
    lagMaxMs: Math.max(...samples.map((s) => s.lagMax)),
    lagP99WorstWindowMs: Math.max(...samples.map((s) => s.lagP99)),
    lagP99MedianWindowMs: q(samples.map((s) => s.lagP99), 50),
    stalls50ms: samples.reduce((a, s) => a + s.stalls50, 0),
    rssPeakMB: mb(Math.max(...samples.map((s) => s.rss))),
    rssStartMB: mb(samples[0]!.rss),
    rssEndMB: mb(samples.at(-1)!.rss),
    arrayBuffersPeakMB: mb(Math.max(...samples.map((s) => s.arrayBuffers))),
    cpuPctMean: +(samples.reduce((a, s) => a + s.cpuPct, 0) / samples.length).toFixed(0),
    cpuPctPeak: Math.max(...samples.map((s) => s.cpuPct)),
    fdsPeak: Math.max(...samples.map((s) => s.fds)),
    fdsEnd: samples.at(-1)!.fds,
  };
}

/** Run `fn` while a separate process polls /api/health every 50 ms; returns fn's value + probe stats from both sides. */
export async function withProbes<T>(server: Server, fn: () => Promise<T>): Promise<{ value: T; health: any; server: ReturnType<typeof summarizeProbe>; ms: number }> {
  const outFile = join(RUN_DIR, `health-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.json`);
  const hp = Bun.spawn(["bun", join(HERE, "health-probe.ts"), "--url", BASE, "--out", outFile], { stdout: "ignore", stderr: "inherit" });
  await sleep(600); // let the probe settle and the server write a couple of idle samples
  const t0 = Date.now();
  const value = await fn();
  const t1 = Date.now();
  await sleep(1100); // capture the tail window
  hp.kill("SIGTERM");
  await hp.exited;
  const health = existsSync(outFile) ? JSON.parse(readFileSync(outFile, "utf8")) : null;
  rmSync(outFile, { force: true });
  return { value, health, server: summarizeProbe(readProbe(server.probeFile, t0, t1 + 1000)), ms: t1 - t0 };
}

export interface DlSpec {
  url: string; clients: number; iterations?: number; headers?: Record<string, string>;
  /** bytes/s per client (0 = unthrottled). */ throttleBps?: number;
  /** abort the request after this many received bytes (leak test). */ abortAfterBytes?: number;
  /** hold the connection open after the headers (do not read) for this many ms. */ stallMs?: number;
  method?: string; workers?: number; urls?: string[]; timeoutMs?: number;
  /** keep every client looping for this long instead of `iterations` rounds. */ durationMs?: number;
}
export interface DlRec { status: number; ttfb: number; total: number; bytes: number; cl: number | null; enc: string | null; err?: string; url: string; aborted?: boolean }

/** Fan a download spec out over several worker processes (so client-side CPU does not become the bottleneck). */
export async function download(spec: DlSpec): Promise<{ recs: DlRec[]; wallMs: number; workerDrift: number[] }> {
  const workers = Math.max(1, Math.min(spec.workers ?? Math.ceil(spec.clients / 40), 4));
  const per = Array.from({ length: workers }, (_, i) => Math.floor(spec.clients / workers) + (i < spec.clients % workers ? 1 : 0)).filter((n) => n > 0);
  const startAt = Date.now() + 400;
  const t0 = performance.now();
  const procs = per.map((n, i) => Bun.spawn(["bun", join(HERE, "dl-worker.ts")], { stdin: new Response(JSON.stringify({ ...spec, clients: n, startAt, idx: i })), stdout: "pipe", stderr: "inherit" }));
  const outs = await Promise.all(procs.map(async (p) => { const txt = await new Response(p.stdout).text(); await p.exited; try { return JSON.parse(txt) as { recs: DlRec[]; drift: number }; } catch { return { recs: [], drift: -1 }; } }));
  return { recs: outs.flatMap((o) => o.recs), wallMs: performance.now() - t0 - 400, workerDrift: outs.map((o) => o.drift) };
}

export function summarizeDl(recs: DlRec[], wallMs: number) {
  const ok = recs.filter((r) => r.status >= 200 && r.status < 400 && !r.err);
  const bad = recs.filter((r) => !(r.status >= 200 && r.status < 400) || r.err);
  const lenMismatch = ok.filter((r) => r.cl !== null && r.bytes !== r.cl && !r.aborted).length;
  const totalBytes = ok.reduce((a, r) => a + r.bytes, 0);
  const encs: Record<string, number> = {};
  for (const r of recs) encs[r.enc ?? "identity"] = (encs[r.enc ?? "identity"] ?? 0) + 1;
  const statuses: Record<string, number> = {};
  for (const r of recs) statuses[r.status] = (statuses[r.status] ?? 0) + 1;
  return {
    requests: recs.length, ok: ok.length, errors: bad.length, lenMismatch, errSample: [...new Set(bad.map((r) => r.err ?? `HTTP ${r.status}`))].slice(0, 3),
    statuses, encodings: encs, totalMB: mb(totalBytes), wallS: +(wallMs / 1000).toFixed(2), throughputMBps: +(mb(totalBytes) / (wallMs / 1000)).toFixed(0),
    ttfb: stats(ok.map((r) => r.ttfb)), total: stats(ok.map((r) => r.total)),
  };
}

export function save(name: string, data: unknown) {
  writeFileSync(join(RESULTS_DIR, `${name}.json`), JSON.stringify(data, null, 2));
}
export function log(...a: unknown[]) { console.log(new Date().toISOString().slice(11, 19), ...a); }

export async function json<T = any>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(BASE + path, init);
  if (!r.ok) throw new Error(`${init?.method ?? "GET"} ${path} -> ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.json() as Promise<T>;
}

// ---------------------------------------------------------------------------- fixtures
export async function createProject(name: string, templateId = "report"): Promise<{ id: string; mainFile: string }> {
  return json("/api/projects", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, templateId }) });
}
export async function putText(id: string, path: string, text: string) {
  const r = await fetch(`${BASE}/api/projects/${id}/files/${path}`, { method: "PUT", body: text });
  if (!r.ok) throw new Error(`PUT ${path}: ${r.status} ${await r.text()}`);
}
export async function putAsset(id: string, path: string, data: Uint8Array | Buffer, mime = "application/octet-stream") {
  const r = await fetch(`${BASE}/api/projects/${id}/assets/${path}`, { method: "PUT", body: data, headers: { "content-type": mime } });
  if (!r.ok) throw new Error(`PUT asset ${path}: ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.json() as Promise<{ hash: string; size: number }>;
}
/** Deterministic pseudo-random (incompressible, like JPEG/PNG data) bytes. */
export function randomBytes(n: number, seed = 1): Uint8Array {
  const out = new Uint8Array(n);
  for (let off = 0; off < n; off += 65536) crypto.getRandomValues(out.subarray(off, Math.min(n, off + 65536)));
  return out;
}
/** Lorem-ipsum-ish typst text of about `bytes` bytes. */
export function typstBody(bytes: number): string {
  const words = "typst collaborative editor performance latency yjs websocket compile semaphore tinymist asset stream backpressure".split(" ");
  let s = "";
  let i = 0;
  while (s.length < bytes) {
    s += `== Section ${i}\n` + Array.from({ length: 40 }, (_, k) => words[(i * 7 + k * 3) % words.length]).join(" ") + ".\n\n";
    i++;
  }
  return s;
}
export function fontFiles(max = 30): { file: string; size: number }[] {
  const dir = process.env.FONT_DIR!;
  const all = [...new Bun.Glob("*.{ttf,otf,ttc}").scanSync(dir)].map((f) => ({ file: f, size: Bun.file(join(dir, f)).size }));
  const big = all.filter((f) => f.size > 5e6).sort((a, b) => b.size - a.size);
  const rest = all.filter((f) => f.size <= 5e6).sort((a, b) => b.size - a.size);
  return [...big, ...rest.slice(0, 5), ...rest.filter((_, i) => i % 12 === 0)].slice(0, max);
}

// ---------------------------------------------------------------------------- populated project (report + images + CJK)
import { deflateSync, crc32 } from "node:zlib";
/** A valid RGB PNG (noisy gradient so it does not compress to nothing). */
export function makePng(w: number, h: number): Uint8Array {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) { const o = y * (w * 3 + 1); raw[o] = 0; for (let x = 0; x < w * 3; x++) raw[o + 1 + x] = ((x * 7 + y * 13) ^ (Math.random() * 64)) & 255; }
  const chunk = (type: string, data: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]));
}
/** Report template + 3 images + a CJK paragraph + `extraKB` of body text in chapter 1. Returns the main file text. */
export async function populateProject(id: string, o: { images?: number; extraKB?: number; cjk?: boolean } = {}) {
  const images = o.images ?? 3;
  let add = "\n\n= Load test content\n" + typstBody((o.extraKB ?? 10) * 1024) + "\n";
  for (let i = 0; i < images; i++) { await putAsset(id, `assets/img${i}.png`, makePng(600 + i * 100, 400), "image/png"); add += `#figure(image("/assets/img${i}.png", width: 60%), caption: [Image ${i}])\n`; }
  if (o.cjk ?? true) add += `\n#text(font: "Noto Sans CJK SC")[这是一个负载测试的中文段落。共同编辑 Typst 文档的性能测试。日本語のテキストも含まれています。]\n`;
  const p = "chapters/01-introduction.typ";
  const cur = await (await fetch(`${BASE}/api/projects/${id}/files/${p}`)).text();
  await putText(id, p, cur + add);
  return add;
}
