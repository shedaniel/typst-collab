/** Download worker: reads a DlSpec on stdin, runs `clients` concurrent clients x `iterations`, prints {recs, drift} JSON. Bodies are drained, never stored or decoded. */
import type { DlRec, DlSpec } from "./lib";
const spec = JSON.parse(await Bun.stdin.text()) as DlSpec & { startAt: number };
const recs: DlRec[] = [];
let maxDrift = 0;
{ let exp = performance.now() + 20; setInterval(() => { const n = performance.now(); maxDrift = Math.max(maxDrift, n - exp); exp = n + 20; }, 20); }
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
await sleep(Math.max(0, spec.startAt - Date.now()));

async function one(url: string): Promise<DlRec> {
  const t0 = performance.now();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), spec.timeoutMs ?? 180_000);
  const rec: DlRec = { status: 0, ttfb: 0, total: 0, bytes: 0, cl: null, enc: null, url };
  try {
    const res = await fetch(url, { method: spec.method ?? "GET", headers: spec.headers, signal: ac.signal, decompress: false } as RequestInit);
    rec.status = res.status; rec.ttfb = performance.now() - t0;
    rec.cl = res.headers.get("content-length") === null ? null : Number(res.headers.get("content-length"));
    rec.enc = res.headers.get("content-encoding");
    if (spec.stallMs) await sleep(spec.stallMs);
    if (res.body) {
      const reader = res.body.getReader();
      let nextAt = performance.now();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        rec.bytes += value.byteLength;
        if (spec.abortAfterBytes && rec.bytes >= spec.abortAfterBytes) { rec.aborted = true; await reader.cancel(); break; }
        if (spec.throttleBps) { nextAt += (value.byteLength / spec.throttleBps) * 1000; const w = nextAt - performance.now(); if (w > 0) await sleep(w); }
      }
    }
  } catch (e) { rec.err = (e as Error).name === "AbortError" ? "timeout" : String((e as Error).message ?? e).slice(0, 120); }
  clearTimeout(timer);
  rec.total = performance.now() - t0;
  return rec;
}
import net from "node:net";
/** Raw HTTP/1.1 client over node:net: real TCP backpressure (pause = stop reading the socket), used for throttled / stalled / aborting readers. */
function rawOne(urlStr: string): Promise<DlRec> {
  const u = new URL(urlStr);
  const t0 = performance.now();
  const rec: DlRec = { status: 0, ttfb: 0, total: 0, bytes: 0, cl: null, enc: null, url: urlStr };
  return new Promise((resolve) => {
    const sock = net.connect(Number(u.port), u.hostname);
    let head = "", headDone = false, finished = false;
    const finish = (err?: string) => { if (finished) return; finished = true; clearTimeout(timer); if (err) rec.err = err; rec.total = performance.now() - t0; sock.destroy(); resolve(rec); };
    const timer = setTimeout(() => finish(rec.status ? "timeout" : "connect-timeout"), spec.timeoutMs ?? 180_000);
    const pauseFor = (ms: number) => { if (ms <= 0) return; sock.pause(); setTimeout(() => sock.resume(), ms); };
    sock.on("connect", () => {
      const hs = Object.entries(spec.headers ?? {}).map(([k, v]) => `${k}: ${v}\r\n`).join("");
      sock.write(`${spec.method ?? "GET"} ${u.pathname}${u.search} HTTP/1.1\r\nHost: ${u.host}\r\nConnection: close\r\n${hs}\r\n`);
    });
    sock.on("data", (buf: Buffer) => {
      let bodyLen = 0;
      if (!headDone) {
        head += buf.toString("latin1");
        const idx = head.indexOf("\r\n\r\n");
        if (idx < 0) return;
        headDone = true; rec.ttfb = performance.now() - t0;
        const lines = head.slice(0, idx).split("\r\n");
        rec.status = Number(lines[0]!.split(" ")[1]);
        for (const l of lines.slice(1)) { const [k, ...v] = l.split(":"); const key = k!.toLowerCase(), val = v.join(":").trim(); if (key === "content-length") rec.cl = Number(val); if (key === "content-encoding") rec.enc = val; }
        bodyLen = head.length - idx - 4; head = "";
        if (spec.stallMs) pauseFor(spec.stallMs);
      } else bodyLen = buf.length;
      rec.bytes += bodyLen;
      if (spec.abortAfterBytes && rec.bytes >= spec.abortAfterBytes) { rec.aborted = true; return finish(); }
      if (spec.throttleBps) pauseFor((bodyLen / spec.throttleBps) * 1000);
      if (rec.cl !== null && rec.bytes >= rec.cl) finish();
    });
    sock.on("error", (e) => finish(e.message));
    sock.on("close", () => finish());
  });
}
const raw = !!(spec.throttleBps || spec.stallMs || spec.abortAfterBytes);
const urls = spec.urls ?? [spec.url];
await Promise.all(Array.from({ length: spec.clients }, async (_, c) => {
  const t0 = performance.now();
  for (let i = 0; spec.durationMs ? performance.now() - t0 < spec.durationMs : i < (spec.iterations ?? 1); i++) recs.push(await (raw ? rawOne : one)(urls[(c * 7 + i) % urls.length]!));
}));
await Bun.write(Bun.stdout, JSON.stringify({ recs, drift: +maxDrift.toFixed(1) }));
process.exit(0);
