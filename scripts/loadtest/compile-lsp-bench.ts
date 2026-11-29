/**
 * Part 4b: typst compile queue + tinymist sessions. `bun compile-lsp-bench.ts [--tag base] [--only compile,lsp,mixed]`
 *  compile: fairness / queueing of the compile semaphore (distinct projects, so the per-project coalescer does not hide it)
 *  lsp:     10/25/50 concurrent tinymist sessions: spawn cost, request latency, process count and RSS
 *  mixed:   20 Yjs editors typing while a compile storm + 25 LSP sessions run
 */
import { readFileSync } from "node:fs";
import { BASE, createProject, log, mb, populateProject, q, save, sleep, startServer, stats, summarizeProbe, readProbe, withProbes, type Server } from "./lib";
import { LspClient } from "./lsp-client";
import { YClient } from "./yclient";
import { typing } from "./typing";

const arg = (n: string, d: string) => (process.argv.includes(`--${n}`) ? process.argv[process.argv.indexOf(`--${n}`) + 1]! : d);
const tag = arg("tag", "base");
const only = arg("only", "compile,lsp,mixed").split(",");
const out: any = { tag };

async function children(serverPid: number, match: RegExp) {
  const p = Bun.spawn(["ps", "-axo", "pid=,ppid=,rss=,command="], { stdout: "pipe" });
  const rows = (await new Response(p.stdout).text()).split("\n").map((l) => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter(Boolean).map((m) => ({ pid: +m![1]!, ppid: +m![2]!, rssKB: +m![3]!, cmd: m![4]! }));
  const byParent = new Map<number, typeof rows>();
  for (const r of rows) (byParent.get(r.ppid) ?? byParent.set(r.ppid, []).get(r.ppid)!).push(r);
  const out: typeof rows = []; const stack = [serverPid];
  while (stack.length) for (const c of byParent.get(stack.pop()!) ?? []) { out.push(c); stack.push(c.pid); }
  return out.filter((r) => match.test(r.cmd));
}
const sysFreeMB = async () => { const p = Bun.spawn(["vm_stat"], { stdout: "pipe" }); const t = await new Response(p.stdout).text(); const page = 16384; const g = (k: string) => Number(new RegExp(`${k}:\\s+(\\d+)`).exec(t)?.[1] ?? 0) * page / 1048576; return Math.round(g("Pages free") + g("Pages inactive") + g("Pages speculative")); };

const s = await startServer(`complsp-${tag}`);
log("server up");
const projects: { id: string }[] = [];
const NP = 44;
for (let i = 0; i < NP; i++) { const p = await createProject(`lt-c-${i}`, "report"); await populateProject(p.id, { images: 2, extraKB: 8 }); projects.push(p); }
log(`${NP} projects ready`);
const mainText = await (await fetch(`${BASE}/api/projects/${projects[0]!.id}/files/chapters/01-introduction.typ`)).text();

const compileOne = async (id: string, kind: "pdf" | "check" | "png") => {
  const t0 = performance.now();
  try {
    const r = kind === "check" ? await fetch(`${BASE}/api/projects/${id}/check`) : await fetch(`${BASE}/api/projects/${id}/compile`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(kind === "pdf" ? { format: "pdf" } : { format: "png", pages: [1], ppi: 72 }) });
    const b = await r.arrayBuffer();
    return { ms: performance.now() - t0, status: r.status, bytes: b.byteLength, done: performance.now() };
  } catch (e) { return { ms: performance.now() - t0, status: 0, bytes: 0, done: performance.now(), err: String(e) }; }
};

if (only.includes("compile")) {
  const solo = []; for (let i = 0; i < 3; i++) solo.push((await compileOne(projects[i]!.id, "pdf")).ms);
  const rows: any[] = [{ name: "solo-pdf", n: 1, ...stats(solo) }];
  const run = async (name: string, ids: string[], kind: "pdf" | "check" | "png") => {
    const t0 = performance.now();
    const subs = ids.map((id, i) => ({ i, start: performance.now() }));
    const r = await withProbes(s, () => Promise.all(ids.map((id) => compileOne(id, kind))));
    const res = r.value;
    const order = res.map((x, i) => ({ i, done: x.done })).sort((a, b) => a.done - b.done).map((x) => x.i);
    // fairness: Spearman-ish: how far is completion order from submission order (0 = FIFO)
    const disp = order.map((sub, rank) => Math.abs(sub - rank));
    const row = { name, n: ids.length, ok: res.filter((x) => x.status === 200).length, fail: res.filter((x) => x.status !== 200).length, statuses: [...new Set(res.map((x) => x.status))], latency: stats(res.map((x) => x.ms)), wallS: +(r.ms / 1000).toFixed(1), fifoMeanDisplacement: +(disp.reduce((a, b) => a + b, 0) / disp.length).toFixed(2), health: { p99: +r.health.lat.p99.toFixed(1), max: +r.health.lat.max.toFixed(1), over100: r.health.over100 }, srv: r.server };
    rows.push(row); log(`compile ${name} n=${ids.length}: lat p50/p95/max=${row.latency.p50}/${row.latency.p95}/${row.latency.max} ok=${row.ok} fail=${row.fail} fifoDisp=${row.fifoMeanDisplacement} health max=${row.health.max} srv lagMax=${r.server.lagMaxMs} rssPeak=${r.server.rssPeakMB}`);
  };
  for (const n of [4, 16, 40]) await run(`pdf-distinct-${n}`, projects.slice(0, n).map((p) => p.id), "pdf");
  await run("check-distinct-40", projects.slice(0, 40).map((p) => p.id), "check");
  await run("png-distinct-16", projects.slice(0, 16).map((p) => p.id), "png");
  await run("pdf-SAME-project-20", Array(20).fill(projects[0]!.id), "pdf");
  // sustained: 40 clients each looping on their own project for 20 s: check max queue wait via latency growth
  {
    const stop = performance.now() + 20_000; const lat: number[] = []; let fails = 0;
    const r = await withProbes(s, () => Promise.all(projects.slice(0, 40).map(async (p) => { while (performance.now() < stop) { const x = await compileOne(p.id, "pdf"); if (x.status === 200) lat.push(x.ms); else fails++; } })));
    const row = { name: "pdf-sustained-40-loops-20s", completed: lat.length, fail: fails, latency: stats(lat), health: { p99: +r.health.lat.p99.toFixed(1), max: +r.health.lat.max.toFixed(1) }, srv: r.server };
    rows.push(row); log(`compile sustained: ${JSON.stringify(row.latency)} completed=${lat.length} fail=${fails} srv rssPeak=${r.server.rssPeakMB}`);
  }
  out.compile = rows;
}

async function lspRamp(n: number, projectsForLsp: { id: string }[], completionsEach = 6) {
  const free0 = await sysFreeMB();
  const t0 = Date.now();
  const clients = Array.from({ length: n }, (_, i) => new LspClient(BASE, projectsForLsp[i % projectsForLsp.length]!.id));
  const initRes: any[] = [];
  const r = await withProbes(s, async () => {
    await Promise.all(clients.map(async (c) => { try { await c.open(); initRes.push(await c.init(mainText)); } catch (e) { initRes.push({ ok: false, initMs: -1, settleMs: -1, err: String(e) }); } }));
    const procs = await children(s.pid, /tinymist/);
    const rssProcs = procs.reduce((a, p) => a + p.rssKB, 0) / 1024;
    const comp: number[] = []; let compFail = 0;
    await Promise.all(clients.map(async (c) => { if (c.closed) { compFail += completionsEach; return; } for (let k = 0; k < completionsEach; k++) { const x = await c.completion(9, 2); if (x.ok) comp.push(x.ms); else compFail++; await sleep(100); } }));
    const procs2 = await children(s.pid, /tinymist/);
    return { procs: procs2.length, tinymistRssMB: Math.round(procs2.reduce((a, p) => a + p.rssKB, 0) / 1024), tinymistRssAfterInitMB: Math.round(rssProcs), comp, compFail };
  });
  const free1 = await sysFreeMB();
  const v = r.value;
  const row = { sessions: n, initOk: initRes.filter((x) => x.ok).length, initFail: initRes.filter((x) => !x.ok).length, initMs: stats(initRes.filter((x) => x.ok).map((x) => x.initMs)), firstCompileSettleMs: stats(initRes.filter((x) => x.ok && x.settleMs > 0).map((x) => x.settleMs)),
    completionMs: stats(v.comp), completionFail: v.compFail, tinymistProcs: v.procs, tinymistRssTotalMB: v.tinymistRssMB, tinymistRssPerProcMB: v.procs ? Math.round(v.tinymistRssMB / v.procs) : 0, systemFreeMBBefore: free0, systemFreeMBAfter: free1,
    health: { p99: +r.health.lat.p99.toFixed(1), max: +r.health.lat.max.toFixed(1), over100: r.health.over100 }, srv: r.server, closedEarly: clients.filter((c) => c.closed).length, closeReasons: [...new Set(clients.filter((c) => c.closed).map((c) => c.closeInfo))] };
  log(`lsp n=${n}: ${JSON.stringify({ ...row, srv: undefined })} srv lagMax=${r.server.lagMaxMs} rss=${r.server.rssPeakMB}`);
  return { row, clients };
}

if (only.includes("lsp")) {
  const rows: any[] = [];
  for (const n of [1, 10, 25, 50]) {
    const free = await sysFreeMB();
    if (free < 6000) { log(`aborting LSP ramp: only ${free} MB free`); break; }
    const { row, clients } = await lspRamp(n, projects.slice(0, 20));
    rows.push(row);
    clients.forEach((c) => c.close());
    // wait for tinymist processes to exit and leak-check
    await sleep(4000);
    const left = await children(s.pid, /tinymist/);
    rows.at(-1).tinymistLeftAfterClose4s = left.length;
    if (left.length) { await sleep(4000); rows.at(-1).tinymistLeftAfterClose8s = (await children(s.pid, /tinymist/)).length; }
    log(`  tinymist left after close: ${rows.at(-1).tinymistLeftAfterClose4s}`);
  }
  out.lsp = rows;
}

if (only.includes("mixed")) {
  const n = 20;
  const eps = projects.slice(40, 43);
  for (const p of eps) { const { putText, typstBody } = await import("./lib"); await putText(p.id, "main.typ", typstBody(150_000)); }
  const editors: YClient[] = [];
  await Promise.all(Array.from({ length: n }, async (_, i) => { const c = new YClient(BASE, eps[i % 3]!.id, `lt-${i}`); await c.connect(); editors[i] = c; }));
  const rows: any[] = [];
  const stormMs = 25_000;
  const compileStorm = async (width: number, ms: number) => { const stop = performance.now() + ms; await Promise.all(projects.slice(0, width).map(async (p) => { while (performance.now() < stop) await compileOne(p.id, "pdf"); })); };
  for (const name of ["idle", "compile-storm-40", "lsp-25", "compile-40+lsp-25"] as const) {
    let lspClients: LspClient[] = [];
    if (name.includes("lsp")) { lspClients = Array.from({ length: 25 }, (_, i) => new LspClient(BASE, projects[i % 20]!.id)); await Promise.all(lspClients.map(async (c) => { await c.open(); await c.init(mainText); })); }
    const r = await withProbes(s, async () => {
      const bg: Promise<unknown>[] = [];
      if (name.includes("compile")) bg.push(compileStorm(40, stormMs));
      if (name.includes("lsp")) bg.push(Promise.all(lspClients.map(async (c) => { const stop = performance.now() + stormMs; while (performance.now() < stop && !c.closed) { await c.completion(9, 2); await sleep(150); } })));
      const typed = await typing(editors, stormMs);
      await Promise.all(bg);
      return typed;
    });
    lspClients.forEach((c) => c.close()); await sleep(3000);
    const row = { phase: name, edit: r.value, health: { p99: +r.health.lat.p99.toFixed(1), max: +r.health.lat.max.toFixed(1), over100: r.health.over100 }, srv: r.server };
    rows.push(row);
    log(`mixed ${name}: edit p50/p95/p99/max=${r.value.lat.p50}/${r.value.lat.p95}/${r.value.lat.p99}/${r.value.lat.max} awareness p99=${r.value.awareness.p99} lost=${r.value.lost} | health max=${row.health.max} | srv lagMax=${r.server.lagMaxMs} rssPeak=${r.server.rssPeakMB} cpu=${r.server.cpuPctMean}`);
  }
  editors.forEach((c) => c.close());
  out.mixed = rows;
}
/** bigproj: per-keystroke cost of the workspace materializer (Workspace.desired() stringifies EVERY file on each debounced sync while an LSP/compile lease is held). */
if (only.includes("bigproj")) {
  const { putText, typstBody } = await import("./lib");
  const rows: any[] = [];
  for (const nFiles of [20, 500, 1500, 3000]) {
    const p = await createProject(`lt-big-${nFiles}`, "blank");
    await putText(p.id, "main.typ", typstBody(100_000));
    let next = 0; const t0 = performance.now();
    await Promise.all(Array.from({ length: 16 }, async () => { for (let i = next++; i < nFiles; i = next++) await putText(p.id, `src/f${i}.typ`, typstBody(10_000)); }));
    const fillS = (performance.now() - t0) / 1000;
    const editors: YClient[] = [];
    await Promise.all(Array.from({ length: 4 }, async (_, i) => { const c = new YClient(BASE, p.id, `lt-${i}`); await c.connect(); editors[i] = c; }));
    for (const withLsp of [false, true]) {
      const lsp = withLsp ? new LspClient(BASE, p.id) : null;
      if (lsp) { await lsp.open(); await lsp.init(await (await fetch(`${BASE}/api/projects/${p.id}/files/main.typ`)).text()); }
      const r = await withProbes(s, () => typing(editors, 15_000));
      lsp?.close(); await sleep(2500);
      const row = { files: nFiles, totalMB: +(nFiles * 10_000 / 1e6).toFixed(1), fillS: +fillS.toFixed(1), lspSessionHoldingWorkspaceLease: withLsp, edit: { p50: r.value.lat.p50, p95: r.value.lat.p95, p99: r.value.lat.p99, max: r.value.lat.max, lost: r.value.lost }, health: { p99: +r.health.lat.p99.toFixed(1), max: +r.health.lat.max.toFixed(1) }, srv: r.server };
      rows.push(row); log(`bigproj files=${nFiles} lsp=${withLsp}: edit p50/p99/max=${row.edit.p50}/${row.edit.p99}/${row.edit.max} | health max=${row.health.max} | srv lagMax=${r.server.lagMaxMs} lagP99worst=${r.server.lagP99WorstWindowMs} cpu=${r.server.cpuPctMean}% rssPeak=${r.server.rssPeakMB}`);
    }
    editors.forEach((c) => c.close());
    await fetch(`${BASE}/api/projects/${p.id}`, { method: "DELETE" }).catch(() => {});
  }
  out.bigproj = rows;
}
for (const p of projects) await fetch(`${BASE}/api/projects/${p.id}`, { method: "DELETE" }).catch(() => {});
save(`complsp-${tag}`, out);
await s.stop();
