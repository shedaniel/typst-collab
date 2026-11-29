/**
 * Part 6: microbenchmarks of synchronous work in the request path (in-process, in-memory blob store, real bun:sqlite on disk).
 * For every operation: wall time and the longest event-loop stall it caused (a 2 ms ticker measures how late it fired).
 * `bun micro-bench.ts [--tag base] [--only name,name]`
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Y from "yjs";
import { zipSync } from "fflate";
import { makeCore, MemoryBlobStore } from "../../apps/server/test/helpers";
import { parseZip } from "../../apps/server/src/core/zip";
import { exportZip } from "../../apps/server/src/core/zip";
import { getFiles } from "../../packages/shared/src/index";
import { save } from "./lib";

const arg = (n: string, d: string) => (process.argv.includes(`--${n}`) ? process.argv[process.argv.indexOf(`--${n}`) + 1]! : d);
const tag = arg("tag", "base");
const only = arg("only", "").split(",").filter(Boolean);
const results: any[] = [];

let tickMax = 0, last = performance.now();
setInterval(() => { const n = performance.now(); tickMax = Math.max(tickMax, n - last - 2); last = n; }, 2);
const measure = async <T>(name: string, note: string, fn: () => Promise<T> | T): Promise<T | undefined> => {
  if (only.length && !only.includes(name.split(":")[0]!)) return undefined;
  await new Promise((r) => setTimeout(r, 30)); tickMax = 0; last = performance.now();
  const t0 = performance.now();
  let v: T | undefined, err: string | undefined;
  try { v = await fn(); } catch (e) { err = String(e).slice(0, 120); }
  const ms = performance.now() - t0;
  await new Promise((r) => setTimeout(r, 30));
  const row: any = { name, note, ms: +ms.toFixed(1), maxLoopStallMs: +tickMax.toFixed(1), blocksLoop: tickMax > 50, err };
  if (typeof v === "number") { row.measuredInsideMs = +v.toFixed(1); note = `[timed section: ${v.toFixed(1)} ms] ${note}`; row.note = note; }
  results.push(row);
  console.log(`${name.padEnd(46)} ${String(row.ms).padStart(9)} ms  stall ${String(row.maxLoopStallMs).padStart(8)} ms  ${err ?? ""} ${note}`);
  return v;
};
const rnd = (n: number) => { const b = new Uint8Array(n); for (let o = 0; o < n; o += 65536) crypto.getRandomValues(b.subarray(o, Math.min(n, o + 65536))); return b; };
const text = (n: number, seed = 0) => { let s = ""; let i = seed; while (s.length < n) s += `line ${i++} lorem ipsum dolor sit amet consectetur #let x${i} = ${i * 31 % 977}\n`; return s.slice(0, n); };

const core = await makeCore({ store: { tickMs: 0, docs: { evictAfterMs: 60_000, compactAfterMs: 3_600_000 }, workspace: { debounceMs: 20, lingerMs: 50 } } });
const { store } = core;

// ---- 1. project listing with many projects
for (const n of [1000, 5000]) {
  await measure(`listProjects:${n}`, "SELECT * + JSON.parse(last_editor) per row; also GET /api/projects", async () => {
    const have = (await store.listProjects()).length;
    const now = Date.now(); // rows only (the cost under test is the listing; createProject itself loads a doc per project)
    for (let i = have; i < n; i++) store.repo.insert({ id: `bulk${i}`, name: `project ${i}`, createdAt: now - i, updatedAt: now - i, mainFile: "main.typ", fileCount: 3, lastEditor: { name: "Someone", icon: "owl", color: "#6b7280", kind: "human" } as any });
    return 0;
  });
  await measure(`listProjects-read:${n}`, "the read only (1000 / 5000 projects)", async () => { for (let i = 0; i < 20; i++) await store.listProjects(); });
}

// ---- 2. text file operations on a large project
const big = await store.createProject({ name: "big" });
await measure("populate-500-files", "500 text files x 10 KB through store.writeText", async () => { for (let i = 0; i < 500; i++) await store.writeText(big.id, `src/f${i}.typ`, text(10_000, i)); });
await measure("readAll:500x10KB", "store.readAll = snapshot (toString of every Y.Text); used by compile index, export, versions", async () => { for (let i = 0; i < 10; i++) await store.readAll(big.id); });
await measure("tree:500", "GET /tree", async () => { for (let i = 0; i < 10; i++) await store.tree(big.id); });
await measure("createVersion:5MB", "snapshot + sha1 + JSON.stringify + Bun.gzipSync + insert (manual 'save version', also the 5-min auto-snapshot)", async () => { await store.createVersion(big.id, { label: "x" }); });
const vers = await store.listVersions(big.id);
await measure("getVersion:5MB", "gunzip + JSON.parse", async () => { await store.getVersion(big.id, vers[0]!.id); });
await measure("restoreVersion:5MB", "applySnapshot + pre-restore snapshot", async () => { await store.restoreVersion(big.id, vers[0]!.id); });
await measure("writeText-2MB-diff", "PUT 2 MB text file with scattered changes (applyDiff / Myers)", async () => {
  const a = text(2_000_000, 1); await store.writeText(big.id, "huge.typ", a);
  const lines = a.split("\n"); for (let i = 0; i < lines.length; i += 50) lines[i] = "changed " + i; await store.writeText(big.id, "huge.typ", lines.join("\n"));
});
await measure("writeText-2MB-rewrite", "PUT 2 MB completely different content", async () => { await store.writeText(big.id, "huge.typ", text(2_000_000, 777777)); });

// ---- 3. asset hashing / upload buffering
for (const mb of [20, 99]) await measure(`putAsset:${mb}MiB`, "sha256 (sync, Bun.CryptoHasher) + blob put (memory store: not network)", async () => { await store.putAsset(big.id, `a/${mb}.bin`, rnd(mb * 1048576)); });
await measure("sha256-only:99MiB", "Bun.CryptoHasher sha256", () => new Bun.CryptoHasher("sha256").update(rnd(99 * 1048576)).digest("hex"));

// ---- 4. zip export / import
await measure("zip-export:5MB-text+50MB-assets", "GET /export.zip consume the stream fully (fflate, memory store returns whole blobs)", async () => {
  for (let i = 0; i < 5; i++) await store.putAsset(big.id, `z/${i}.bin`, rnd(10 * 1048576));
  const all = await store.readAll(big.id);
  const stream = exportZip(store as any, big.id, { files: all.files, assets: Object.fromEntries(Object.entries(all.assets).filter(([p]) => p.startsWith("z/"))) });
  let n = 0; const reader = stream.getReader(); for (;;) { const r = await reader.read(); if (r.done) break; n += r.value.byteLength; }
  return n;
});
const zipEntries: Record<string, Uint8Array> = {};
for (let i = 0; i < 500; i++) zipEntries[`src/f${i}.typ`] = new TextEncoder().encode(text(10_000, i));
for (let i = 0; i < 5; i++) zipEntries[`a/${i}.bin`] = rnd(10 * 1048576);
const zipBytes = await measure("zip-build:5MB-text+50MB-assets", "test fixture (fflate zipSync, level 0 for assets)", () => zipSync(Object.fromEntries(Object.entries(zipEntries).map(([k, v]) => [k, [v, { level: k.endsWith(".bin") ? 0 : 6 }]])) as any));
await measure("zip-import-parse:55MB", "POST /projects/import -> parseZip (fflate unzipSync, all entries inflated synchronously)", () => parseZip(zipBytes ?? zipSync({})));
await measure("zip-import-full:55MB", "parseZip + 500 writeText + 5 putAsset + createVersion", async () => {
  const parsed = parseZip(zipBytes!);
  const p = await store.createProject({ name: "imp" });
  for (const [path, t] of Object.entries(parsed.files)) await store.writeText(p.id, path, t);
  for (const [path, d] of Object.entries(parsed.assets)) await store.putAsset(p.id, path, d);
  await store.createVersion(p.id, { kind: "import", label: "Imported from ZIP" });
});

// ---- 5. yjs update log: persistence, compaction, load
const tiny = await store.createProject({ name: "tinylog" });
await store.writeText(tiny.id, "main.typ", text(150_000));
for (const updates of [10_000]) {
  await measure(`yjs-append-updates:${updates}`, "one INSERT per Yjs update on the loop (bun:sqlite sync, WAL) + observers: cost per keystroke = ms / updates", async () => {
    const l = core.store.docs.acquire(tiny.id);
    const t = getFiles(l.doc).get("main.typ")!;
    (l as any).rows = -1_000_000; // keep the auto-compaction (500 rows) out of this measurement
    for (let i = 0; i < updates; i++) t.insert(Math.floor(Math.random() * t.length), "x");
    core.store.docs.release(l);
  });
}
// replay / compaction of a long update log, built outside the server (pure Yjs, then raw INSERTs) so only the server side is timed
const logProject = await store.createProject({ name: "longlog" });
let genMs = 0;
const longLog = (() => {
  const t0 = performance.now(); const d = new Y.Doc(); const ups: Uint8Array[] = []; d.on("update", (u: Uint8Array) => ups.push(u));
  const txt = d.getMap<Y.Text>("files"); d.transact(() => txt.set("main.typ", new Y.Text(text(150_000))));
  const t = txt.get("main.typ")!;
  for (let i = 0; i < 100_000; i++) { const pos = Math.floor(Math.random() * t.length); if (i % 4 === 3) t.delete(pos, 1); else t.insert(pos, String.fromCharCode(97 + (i % 26))); }
  genMs = performance.now() - t0; return ups;
})();
console.log(`(fixture: generated ${longLog.length} Yjs updates in ${genMs.toFixed(0)} ms)`);
store.docs.destroy(logProject.id);
core.db.query("DELETE FROM yjs_updates WHERE project_id = ?").run(logProject.id);
const insRow = core.db.query("INSERT INTO yjs_updates (project_id, data) VALUES (?, ?)");
core.db.transaction(() => { for (const u of longLog) insRow.run(logProject.id, u); })();
await measure("yjs-load-100k-update-rows", "doc load WITHOUT prior compaction (server killed before compact fired): DocManager.acquire replays 100k rows synchronously", async () => { core.store.docs.acquire(logProject.id); });
await measure("yjs-compact:100k-rows-fragmented", "first compaction after that load", async () => { const l = core.store.docs.peek(logProject.id)!; core.store.docs.compact(l); core.store.docs.release(l); });
for (const sizeKB of [150, 1000, 4000]) {
  await measure(`yjs-compact-500-updates:${sizeKB}KB-doc`, "the periodic compaction (every 500 updates) for a doc of this size", async () => {
    const p = await store.createProject({ name: `c${sizeKB}` });
    await store.writeText(p.id, "main.typ", text(Math.min(sizeKB * 1000, 2_000_000)));
    if (sizeKB > 2000) await store.writeText(p.id, "b.typ", text(2_000_000, 5)), await store.writeText(p.id, "c.typ", text(sizeKB * 1000 - 2_000_000, 9));
    const l = core.store.docs.acquire(p.id); const t = getFiles(l.doc).get("main.typ")!;
    (l as any).rows = -1_000_000; for (let i = 0; i < 500; i++) t.insert(Math.floor(Math.random() * t.length), "k");
    (l as any).rows = 501;
    const t0 = performance.now(); core.store.docs.compact(l); const ms = performance.now() - t0;
    core.store.docs.release(l); return ms;
  });
}

// ---- 6. activity prune / agent changes
await measure("activity-prune-all", "ActivityLog.prune(): DELETE ... NOT IN (SELECT ... LIMIT 5000) for one project with 20k events + age prune", async () => {
  const db = core.db;
  const ins = db.query("INSERT INTO activity (id, project_id, at, kind, actor, actor_key, path, detail, version_id, added, removed) VALUES (?, ?, ?, 'edit', NULL, 'h:x', 'main.typ', 'd', NULL, 1, 1)");
  db.transaction(() => { for (let i = 0; i < 20_000; i++) ins.run(`e${i}`, big.id, Date.now() - i * 1000); })();
  const t0 = performance.now(); store.activity.prune(big.id); return performance.now() - t0;
});

await measure("activity-prune-1M-rows", "hourly ActivityLog.prune() (DELETE ... WHERE at < ?) with 1,000,000 rows in the table (index is (project_id, at), not (at))", async () => {
  const db = core.db;
  const ins = db.query("INSERT INTO activity (id, project_id, at, kind, actor, actor_key, path, detail, version_id, added, removed) VALUES (?, ?, ?, 'edit', NULL, 'h:x', 'main.typ', 'd', NULL, 1, 1)");
  db.transaction(() => { for (let i = 0; i < 1_000_000; i++) ins.run(`m${i}`, `proj${i % 200}`, Date.now() - (i % 5000) * 1000); })();
  await new Promise((r) => setTimeout(r, 30)); tickMax = 0; last = performance.now(); // only the prune itself
  const t0 = performance.now(); store.activity.prune(); return performance.now() - t0;
});
await measure("yjs-load-compacted-4MB-doc", "doc load of a compacted 4 MB project (1 row): DocManager.acquire = Y.applyUpdate", async () => {
  const p = await store.createProject({ name: "load4mb" });
  for (let i = 0; i < 4; i++) await store.writeText(p.id, `f${i}.typ`, text(1_000_000, i));
  const l = core.store.docs.acquire(p.id); core.store.docs.compact(l); core.store.docs.release(l); core.store.docs.destroy(p.id);
  await new Promise((r) => setTimeout(r, 30)); tickMax = 0; last = performance.now();
  const t0 = performance.now(); const l2 = core.store.docs.acquire(p.id); const ms = performance.now() - t0; core.store.docs.release(l2); return ms;
});

// ---- 7. static: sync compression helpers that are (or could be) on the request path
const wasm = await Bun.file(join(process.env.WEB_DIST_DIR!, "assets", (await Array.fromAsync(new Bun.Glob("typst_ts_web_compiler_bg*.wasm").scan(join(process.env.WEB_DIST_DIR!, "assets"))))[0]!)).bytes();
await measure("bun.gzipSync:28MB-wasm", "NOT used on the request path (the server uses node:zlib async); shows what a sync call would cost", () => Bun.gzipSync(wasm));
await measure("node-zlib-async-gzip:28MB-wasm", "what the server does (threadpool); loop stall should be ~0", async () => { const { gzip } = await import("node:zlib"); await new Promise((r) => gzip(wasm, { level: 6 }, r)); });
await measure("node-zlib-async-brotli-q9:28MB-wasm", "what the server does for the first br pass", async () => { const { brotliCompress, constants: c } = await import("node:zlib"); await new Promise((r) => brotliCompress(wasm, { params: { [c.BROTLI_PARAM_QUALITY]: 9, [c.BROTLI_PARAM_SIZE_HINT]: wasm.byteLength, [c.BROTLI_PARAM_LGWIN]: 24 } }, r)); });

core.cleanup();
save(`micro-${tag}`, results);
console.log("done");
process.exit(0);
