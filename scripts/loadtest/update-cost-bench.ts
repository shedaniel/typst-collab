/**
 * Does the per-keystroke server cost grow with the number of edits a loaded doc has seen? (A doc with connected peers is never reloaded/compacted
 * in memory.) 5,000 random 1-char inserts per batch into a 150 KB Y.Text, 8 batches; ms per batch for 4 variants:
 *   bare-yjs            plain Y.Doc
 *   yjs+delta-observer  + files.observeDeep reading `ev.delta` like core/activity-observer.ts does
 *   yjs+changes-observer + observeDeep reading only transaction/`ev.changes.added` sizes (no delta)
 *   server-full         DocManager path: observers + SQLite insert per update (acquire/transact like a websocket peer)
 *   server-muted        same with the activity observer muted (bulk import mode) -> isolates SQLite + meta bookkeeping
 */
import * as Y from "yjs";
const SRC = process.env.LT_SRC ?? new URL("../..", import.meta.url).pathname;
const { makeCore } = await import(`${SRC}/apps/server/test/helpers`);
const { getFiles } = await import(`${SRC}/packages/shared/src/index`);
import { save } from "./lib";
const text = (n: number) => { let s = "", i = 0; while (s.length < n) s += `line ${i++} lorem ipsum dolor sit amet #let x${i} = ${i * 31 % 977}\n`; return s.slice(0, n); };
const batches = Number(process.argv.includes("--batches") ? process.argv[process.argv.indexOf("--batches") + 1] : 8), N = 5000;
const run = (t: Y.Text) => { const t0 = performance.now(); for (let i = 0; i < N; i++) t.insert(Math.floor(Math.random() * t.length), "x"); return performance.now() - t0; };
const out: Record<string, number[]> = {};
const series = (name: string, t: Y.Text) => { out[name] = []; for (let b = 0; b < batches; b++) out[name]!.push(+run(t).toFixed(0)); console.log(name.padEnd(22), out[name]!.map((x) => String(x).padStart(6)).join(" "), "ms per 5k inserts"); };
const serverOnly = process.argv.includes("--server-only");
if (!serverOnly) { const d = new Y.Doc(); const f = d.getMap<Y.Text>("files"); f.set("main.typ", new Y.Text(text(150_000))); series("bare-yjs", f.get("main.typ")!); }
if (!serverOnly) { const d = new Y.Doc(); const f = d.getMap<Y.Text>("files"); f.set("main.typ", new Y.Text(text(150_000)));
  f.observeDeep((events) => { let a = 0, r = 0; for (const ev of events) if (ev.target instanceof Y.Text) for (const x of (ev as Y.YTextEvent).delta) { if (typeof x.insert === "string") a += x.insert.length; if (x.delete) r += x.delete; } void a; void r; });
  series("yjs+delta-observer", f.get("main.typ")!); }
if (!serverOnly) { const d = new Y.Doc(); const f = d.getMap<Y.Text>("files"); f.set("main.typ", new Y.Text(text(150_000)));
  f.observeDeep((events, tr) => { let a = 0; for (const ev of events) if (ev.target instanceof Y.Text) { for (const it of ev.changes.added) a += it.length; } void a; void tr; });
  series("yjs+changes-observer", f.get("main.typ")!); }
const core = await makeCore({ store: { tickMs: 0, docs: { evictAfterMs: 600_000, compactAfterMs: 3_600_000 } } });
for (const [name, muted] of [["server-full", false], ["server-muted", true]] as const) {
  const p = await core.store.createProject({ name });
  await core.store.writeText(p.id, "main.typ", text(150_000));
  const l = core.store.docs.acquire(p.id); (l as any).rows = -1_000_000_000; const t = getFiles(l.doc).get("main.typ")!;
  if (muted) await core.store.withoutActivity(p.id, async () => series(name, t)); else series(name, t);
  core.store.docs.release(l);
}
core.cleanup();
save("update-cost" + (process.env.LT_TAG ? "-" + process.env.LT_TAG : ""), out);
process.exit(0);
