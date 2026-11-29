/**
 * Separate-process event-loop probe: GET /api/health every 50 ms; run until SIGTERM, then print JSON
 * {n, errors, lat:{p50,p95,p99,max}, selfDrift:{p99,max}} to --out. `selfDrift` is this process's own timer lateness, so client-side
 * stalls are not blamed on the server.
 * usage: bun health-probe.ts --url http://localhost:3500 --out file.json [--interval 50]
 */
import { writeFileSync } from "node:fs";
const arg = (n: string, d?: string) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1]! : d; };
const url = arg("url", "http://localhost:3500")! + "/api/health";
const outFile = arg("out")!;
const interval = Number(arg("interval", "50"));
const lat: number[] = [], drift: number[] = [];
let errors = 0, stop = false;
const q = (a: number[], p: number) => (a.length ? [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor((p / 100) * a.length))]! : 0);
const finish = () => {
  if (stop) return; stop = true;
  const r = { n: lat.length, errors, lat: { p50: q(lat, 50), p95: q(lat, 95), p99: q(lat, 99), max: Math.max(0, ...lat) }, selfDrift: { p99: q(drift, 99), max: Math.max(0, ...drift) }, over100: lat.filter((x) => x > 100).length, over500: lat.filter((x) => x > 500).length };
  writeFileSync(outFile, JSON.stringify(r)); process.exit(0);
};
process.on("SIGTERM", finish); process.on("SIGINT", finish);
let next = performance.now();
while (!stop) {
  const t0 = performance.now();
  drift.push(Math.max(0, t0 - next));
  try { const r = await fetch(url, { signal: AbortSignal.timeout(10_000) }); await r.arrayBuffer(); lat.push(performance.now() - t0); } catch { errors++; lat.push(10_000); }
  next = Math.max(performance.now(), t0 + interval);
  await Bun.sleep(Math.max(0, next - performance.now()));
}
