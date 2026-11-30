/**
 * ZIP import/export of a large project through REST. `bun zip-bench.ts [--tag base] [--assets 8 --assetMB 25 --files 300]`
 * Builds an uncompressed ZIP in memory (so the server has to unzip + store N large assets), POSTs it raw, then downloads export.zip.
 * Reports duration, server RSS peak and the longest event-loop stall for each step (the whole ZIP is in memory on the server: parseZip is sync).
 */
import { zipSync } from "fflate";
import { BASE, log, mb, save, sleep, startServer, withProbes, randomBytes, typstBody } from "./lib";
const arg = (n: string, d: string) => (process.argv.includes(`--${n}`) ? process.argv[process.argv.indexOf(`--${n}`) + 1]! : d);
const tag = arg("tag", "base"), nAssets = Number(arg("assets", "8")), assetMB = Number(arg("assetMB", "25")), nFiles = Number(arg("files", "300"));
const s = await startServer(`zip-${tag}`);
await sleep(2000);
const entries: Record<string, any> = { "main.typ": [new TextEncoder().encode("= hi\n"), { level: 6 }] };
for (let i = 0; i < nFiles; i++) entries[`src/f${i}.typ`] = [new TextEncoder().encode(typstBody(8_000)), { level: 6 }];
for (let i = 0; i < nAssets; i++) entries[`assets/a${i}.bin`] = [randomBytes(assetMB * 1048576), { level: 0 }];
const zip = zipSync(entries);
log(`zip: ${mb(zip.byteLength)} MB, ${Object.keys(entries).length} entries`);
const out: any = { tag, zipMB: mb(zip.byteLength), entries: Object.keys(entries).length };
const imp = await withProbes(s, async () => { const t = performance.now(); const r = await fetch(`${BASE}/api/projects/import?name=zipbench`, { method: "POST", body: zip, headers: { "content-type": "application/zip" } }); const j: any = await r.json().catch(() => ({})); return { status: r.status, ms: Math.round(performance.now() - t), id: j.id as string, error: j.error?.message }; });
out.import = { ...imp.value, srv: imp.server, healthMaxMs: imp.health.lat.max };
log(`import: ${JSON.stringify(out.import)}`);
if (imp.value.id) {
  await sleep(2500);
  const exp = await withProbes(s, async () => { const t = performance.now(); const r = await fetch(`${BASE}/api/projects/${imp.value.id}/export.zip`); let n = 0; const rd = r.body!.getReader(); for (;;) { const x = await rd.read(); if (x.done) break; n += x.value.byteLength; } return { status: r.status, ms: Math.round(performance.now() - t), MB: mb(n) }; });
  out.export = { ...exp.value, srv: exp.server, healthMaxMs: exp.health.lat.max };
  log(`export: ${JSON.stringify(out.export)}`);
  await fetch(`${BASE}/api/projects/${imp.value.id}`, { method: "DELETE" });
}
save(`zip-${tag}`, out);
await s.stop();
