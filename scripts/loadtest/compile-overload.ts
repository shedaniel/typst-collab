/**
 * Compile queue under overload + abandoned requests. `bun compile-overload.ts [--tag base]`
 *  A) 300 DISTINCT compile jobs at once (40 projects x PNG ppi variants so the coalescer cannot merge them): queue wait, any shedding?
 *  B) the same 300 jobs but every client disconnects after 500 ms: does the server still run all of them (work for nobody)?
 */
import { BASE, createProject, log, populateProject, save, sleep, startServer, stats, withProbes } from "./lib";
const tag = process.argv.includes("--tag") ? process.argv[process.argv.indexOf("--tag") + 1]! : "base";
const s = await startServer(`overload-${tag}`);
const projects: { id: string }[] = [];
for (let i = 0; i < 40; i++) { const p = await createProject(`lt-o-${i}`, "report"); await populateProject(p.id, { images: 1, extraKB: 4 }); projects.push(p); }
await sleep(1000);
const body = (k: number) => JSON.stringify({ format: "png", pages: [1], ppi: 40 + k });
const jobs = Array.from({ length: 300 }, (_, i) => ({ id: projects[i % 40]!.id, k: i }));
const typstProcs = async () => { const p = Bun.spawn(["ps", "-axo", "ppid=,command="], { stdout: "pipe" }); const t = await new Response(p.stdout).text(); return t.split("\n").filter((l) => l.trim().startsWith(String(s.pid) + " ") && /typst compile/.test(l)).length; };
const out: any = { tag };
{
  const t0 = performance.now();
  const r = await withProbes(s, () => Promise.all(jobs.map(async (j) => { const t = performance.now(); try { const x = await fetch(`${BASE}/api/projects/${j.id}/compile`, { method: "POST", headers: { "content-type": "application/json" }, body: body(j.k) }); await x.arrayBuffer(); return { ms: performance.now() - t, status: x.status }; } catch { return { ms: performance.now() - t, status: 0 }; } })));
  out.A = { jobs: 300, statuses: r.value.reduce((a: any, x) => ((a[x.status] = (a[x.status] ?? 0) + 1), a), {}), latency: stats(r.value.map((x) => x.ms)), wallS: +((performance.now() - t0) / 1000).toFixed(1), health: { max: r.health.lat.max } };
  log(`A: ${JSON.stringify(out.A)}`);
}
{
  // B) 300 raw TCP clients (no client-side connection pool), request fully sent, then every socket destroyed after 500 ms
  await sleep(2000);
  const net = await import("node:net");
  const t0 = performance.now();
  const socks: any[] = [];
  let sent = 0;
  await Promise.all(jobs.map((j) => new Promise<void>((resolve) => {
    const b = body(1000 + j.k);
    const sock = net.connect(Number(new URL(BASE).port), "localhost");
    socks.push(sock);
    sock.on("connect", () => { sock.write(`POST /api/projects/${j.id}/compile HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(b)}\r\nConnection: close\r\n\r\n${b}`, () => { sent++; resolve(); }); });
    sock.on("error", () => resolve());
  })));
  await sleep(500);
  socks.forEach((x) => x.destroy());
  let lastBusy = 0, maxProcs = 0;
  for (let i = 0; i < 400; i++) { const n = await typstProcs(); maxProcs = Math.max(maxProcs, n); if (n > 0) lastBusy = performance.now() - t0; if (i > 6 && n === 0) { await sleep(1500); if ((await typstProcs()) === 0) break; } await sleep(250); }
  out.B = { jobs: 300, requestsFullySent: sent, clientsGoneAfterMs: 500, serverKeptRunningTypstForS: +(lastBusy / 1000).toFixed(1), maxParallelTypst: maxProcs };
  log(`B: ${JSON.stringify(out.B)}`);
}
for (const p of projects) await fetch(`${BASE}/api/projects/${p.id}`, { method: "DELETE" }).catch(() => {});
save(`overload-${tag}`, out);
await s.stop();
