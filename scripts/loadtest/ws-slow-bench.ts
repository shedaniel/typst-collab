/**
 * WebSocket backpressure: N peers connect to a project's Yjs endpoint and then STOP READING (raw TCP, kernel buffers fill up), while one editor
 * pushes ~1 MB/s of updates (200 KB inserts). Does the server buffer without bound / does the loop suffer / does anything close the stalled peers?
 * `bun ws-slow-bench.ts [--peers 10] [--seconds 40] [--tag base]`
 */
import net from "node:net";
import { BASE, createProject, log, save, sleep, startServer, withProbes, readProbe, summarizeProbe } from "./lib";
import { YClient } from "./yclient";
import * as Y from "yjs";
const arg = (n: string, d: string) => (process.argv.includes(`--${n}`) ? process.argv[process.argv.indexOf(`--${n}`) + 1]! : d);
const peers = Number(arg("peers", "10")), seconds = Number(arg("seconds", "40")), tag = arg("tag", "base");
const s = await startServer(`wsslow-${tag}`);
const p = await createProject("lt-wsslow", "blank");
const stalled: net.Socket[] = []; let closedByServer = 0;
for (let i = 0; i < peers; i++) await new Promise<void>((resolve) => {
  const sock = net.connect(Number(new URL(BASE).port), "localhost");
  sock.on("connect", () => sock.write(`GET /ws/yjs/${p.id} HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${btoa(String(Math.random()).slice(2, 18))}\r\nSec-WebSocket-Version: 13\r\n\r\n`));
  let got = false;
  sock.on("data", () => { if (!got) { got = true; sock.pause(); resolve(); } }); // read the 101 + first frames once, then never again
  sock.on("close", () => { closedByServer++; }); sock.on("error", () => {});
  stalled.push(sock);
});
log(`${peers} stalled peers attached`);
const ed = new YClient(BASE, p.id, "editor"); await ed.connect();
const text = ed.doc.getMap<Y.Text>("files").get("main.typ")!;
const chunk = "x".repeat(200_000);
const base0 = readProbe(s.probeFile).at(-1)?.rss ?? 0;
const t0 = Date.now();
const r = await withProbes(s, async () => { const stop = Date.now() + seconds * 1000; let sent = 0; while (Date.now() < stop) { text.insert(0, chunk); sent += chunk.length; if (text.length > 6_000_000) text.delete(0, text.length - 100_000); await sleep(200); } return sent; });
const samples = readProbe(s.probeFile, t0);
const out = { tag, peers, seconds, bytesPushedMB: +(r.value / 1048576).toFixed(0), rssStartMB: +(base0 / 1048576).toFixed(0), rssPeakMB: +(Math.max(...samples.map((x) => x.rss)) / 1048576).toFixed(0), rssEndMB: +(samples.at(-1)!.rss / 1048576).toFixed(0), stalledPeersClosedByServer: closedByServer, lagMaxMs: r.server.lagMaxMs, healthMaxMs: r.health.lat.max, perSecondRss: samples.map((x) => Math.round(x.rss / 1048576)) };
log(JSON.stringify({ ...out, perSecondRss: undefined }));
save(`wsslow-${tag}`, out);
stalled.forEach((x) => x.destroy()); ed.close();
await fetch(`${BASE}/api/projects/${p.id}`, { method: "DELETE" }).catch(() => {});
await s.stop();
