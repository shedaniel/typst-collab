/**
 * In-server instrumentation, injected with `bun --preload` (no source change needed, so the same probe runs before/after a patch).
 *   LT_PROBE_OUT=<file.jsonl>   append one JSON line per second: event-loop lag (max/p50/p99/count of 10 ms timer drifts),
 *                               rss/heap, process.cpuUsage() delta, open fds, and (when LT_PROBE_EVENTS) 100 ms stalls
 * Lag = how late a 10 ms setInterval fires. Any request-path code that blocks the loop shows up here.
 */
import { appendFileSync, readdirSync } from "node:fs";

const out = process.env.LT_PROBE_OUT;
if (out) {
  const TICK = 10;
  let expected = performance.now() + TICK;
  let drifts: number[] = [];
  let lastCpu = process.cpuUsage();
  let lastWall = performance.now();
  let stalls = 0;
  const q = (a: number[], p: number) => (a.length ? [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor((p / 100) * a.length))]! : 0);
  setInterval(() => {
    const now = performance.now();
    const d = Math.max(0, now - expected);
    drifts.push(d);
    if (d > 50) stalls++;
    expected = now + TICK;
  }, TICK);
  setInterval(() => {
    const now = performance.now();
    const cpu = process.cpuUsage();
    const mem = process.memoryUsage();
    let fds = -1;
    try { fds = readdirSync("/dev/fd").length; } catch {}
    const wall = now - lastWall;
    appendFileSync(out, JSON.stringify({
      t: Date.now(), lagMax: +Math.max(0, ...drifts).toFixed(1), lagP50: +q(drifts, 50).toFixed(1), lagP99: +q(drifts, 99).toFixed(1), ticks: drifts.length, stalls50: stalls,
      rss: mem.rss, heapUsed: mem.heapUsed, external: mem.external, arrayBuffers: mem.arrayBuffers,
      cpuPct: +(((cpu.user - lastCpu.user + cpu.system - lastCpu.system) / 1000 / wall) * 100).toFixed(1), fds,
    }) + "\n");
    drifts = []; stalls = 0; lastCpu = cpu; lastWall = now;
  }, 1000);
}
