/** Shared typing workload: N Yjs clients insert tokens into main.typ and measure delivery latency to the other editors of the same project. */
import * as Y from "yjs";
import { sleep, stats } from "./lib";
import type { YClient } from "./yclient";

/** Run the typing workload for `ms`; returns latency stats. */
export async function typing(clients: YClient[], ms: number, keyHz = 5) {
  const startedAt = performance.now();
  const sent = new Map<string, { t: number; project: string; from: number }>();
  const lat: number[] = [], awLat: number[] = [];
  const got = new Map<string, Set<number>>(); // token -> receivers
  const projectsOf = clients.map((c) => c.projectId);
  const receivers = (project: string) => clients.filter((c) => c.projectId === project).length - 1;
  let driftMax = 0;
  { let exp = performance.now() + 10; const iv = setInterval(() => { const n = performance.now(); driftMax = Math.max(driftMax, n - exp); exp = n + 10; }, 10); setTimeout(() => clearInterval(iv), ms + 5000); }
  const unsub: (() => void)[] = [];
  clients.forEach((c, ci) => {
    const text = c.doc.getMap<Y.Text>("files").get("main.typ")!;
    const obs = (ev: Y.YTextEvent, tr: Y.Transaction) => {
      if (tr.origin !== c) return; // only remote updates
      const now = performance.now();
      for (const d of ev.delta) if (typeof d.insert === "string") for (const m of d.insert.matchAll(/\[(\d+):(\d+)\]/g)) {
        const tok = `${m[1]}:${m[2]}`; const s = sent.get(tok); if (!s) continue;
        lat.push(now - s.t); let g = got.get(tok); if (!g) got.set(tok, (g = new Set())); g.add(ci);
      }
    };
    text.observe(obs); unsub.push(() => text.unobserve(obs));
    const aw = ({ added, updated }: { added: number[]; updated: number[] }, origin: unknown) => {
      if (origin !== c) return; const now = performance.now();
      for (const id of [...added, ...updated]) { if (id === c.doc.clientID) continue; const st = c.awareness.getStates().get(id) as { ping?: { t: number; ci: number } } | undefined; if (st?.ping && st.ping.t >= startedAt && projectsOf[st.ping.ci] === c.projectId) awLat.push(now - st.ping.t); } // (older ping = heartbeat re-send of a stale state, not a latency)
    };
    c.awareness.on("update", aw); unsub.push(() => c.awareness.off("update", aw));
  });
  const stop = performance.now() + ms;
  let seq = 0, nSent = 0;
  const typists = clients.map(async (c, ci) => {
    const text = c.doc.getMap<Y.Text>("files").get("main.typ")!;
    let n = 0, lastAw = 0;
    await sleep(Math.random() * 200);
    while (performance.now() < stop) {
      if (c.closed) break;
      const tok = `${ci}:${n++}`;
      const pos = Math.floor(Math.random() * text.length);
      sent.set(tok, { t: performance.now(), project: c.projectId, from: ci });
      c.doc.transact(() => text.insert(pos, `[${tok}]`)); nSent++;
      if (performance.now() - lastAw > 500) { lastAw = performance.now(); c.awareness.setLocalStateField("ping", { t: performance.now(), ci }); }
      if (n % 10 === 0) { // backspace the oldest tokens now and then, like a real editor (keeps the doc size flat)
        const s = text.toString(); const m = /\[\d+:\d+\]/.exec(s); if (m) c.doc.transact(() => text.delete(m.index, m[0].length));
      }
      await sleep(1000 / keyHz * (0.6 + Math.random() * 0.8));
    }
  });
  await Promise.all(typists);
  await sleep(1500); // grace for in-flight deliveries
  unsub.forEach((f) => f());
  let lost = 0, expected = 0;
  for (const [tok, s] of sent) { const e = receivers(s.project); expected += e; lost += e - (got.get(tok)?.size ?? 0); }
  return { sent: nSent, expectedDeliveries: expected, delivered: lat.length, lost, lostPct: +(100 * lost / Math.max(1, expected)).toFixed(3), lat: stats(lat), awareness: stats(awLat), clientDriftMaxMs: +driftMax.toFixed(1), closed: clients.filter((c) => c.closed).length, errors: clients.filter((c) => c.error).map((c) => c.error).slice(0, 3) };
}

