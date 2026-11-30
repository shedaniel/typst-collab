import { readFileSync } from "node:fs";
import { killTree } from "./exec";
import { log } from "../core/log";

/**
 * Resident-memory watchdog for the typst / tinymist children. A single `#let a = range(3000000000)` took a compile to 5.2 GiB in about a second
 * and an OOM kill of the whole container is what ends such a process otherwise. One timer (250 ms) looks at every registered child: Linux reads
 * `/proc/<pid>/statm`, other systems ask `ps` once for all of them. Above the limit the child's process group is killed and the owner is told
 * (`onExceed`), which turns it into a normal compile error / closed language-server socket. Limits are per child; 0 = not watched.
 */
const INTERVAL_MS = 250;

interface Watched { pid: number; limitBytes: number; kind: WatchKind; projectId?: string; onExceed: (rssBytes: number) => void; peak: number }
export type WatchKind = "compile" | "lsp";

const watched = new Map<number, Watched>();
let timer: ReturnType<typeof setInterval> | null = null;
const listeners = new Set<(e: { kind: WatchKind; projectId?: string; rssBytes: number; limitBytes: number }) => void>();
const PAGE = 4096;
const hasProc = (() => { try { readFileSync("/proc/self/statm"); return true; } catch { return false; } })();

/** Be told about every child that was killed for its memory (the app turns it into an audit-visible counter). */
export function onMemoryKill(fn: (e: { kind: WatchKind; projectId?: string; rssBytes: number; limitBytes: number }) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

async function sample(pids: number[]): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  if (hasProc) {
    for (const pid of pids) {
      try { out.set(pid, Number(readFileSync(`/proc/${pid}/statm`, "utf8").split(" ")[1]) * PAGE); } catch { /* gone */ }
    }
    return out;
  }
  const p = Bun.spawn(["ps", "-o", "pid=,rss=", "-p", pids.join(",")], { stdout: "pipe", stderr: "ignore" });
  const text = await new Response(p.stdout).text();
  for (const line of text.split("\n")) { const [pid, kb] = line.trim().split(/\s+/); if (pid && kb) out.set(Number(pid), Number(kb) * 1024); }
  return out;
}

let ticking = false;
async function tick() {
  if (ticking || !watched.size) return;
  ticking = true;
  try {
    const rss = await sample([...watched.keys()]);
    for (const w of [...watched.values()]) {
      const bytes = rss.get(w.pid);
      if (bytes === undefined) continue;
      w.peak = Math.max(w.peak, bytes);
      if (bytes > w.limitBytes && watched.delete(w.pid)) {
        log.warn("child killed: memory limit", { kind: w.kind, project: w.projectId, rssMB: Math.round(bytes / 1048576), limitMB: Math.round(w.limitBytes / 1048576) });
        killTree(w.pid);
        for (const l of listeners) { try { l({ kind: w.kind, projectId: w.projectId, rssBytes: bytes, limitBytes: w.limitBytes }); } catch { /* listener bugs must not stop the watchdog */ } }
        w.onExceed(bytes);
      }
    }
  } catch (e) {
    log.debug("memory watchdog sample failed", { error: e });
  } finally { ticking = false; }
}

/** Watch `pid`; returns the function that stops watching (call it when the child exits). `limitMb` 0/undefined = nothing is registered. */
export function watchMemory(pid: number | undefined, o: { limitMb: number | undefined; kind: WatchKind; projectId?: string; onExceed: (rssBytes: number) => void }): () => void {
  if (!pid || !o.limitMb || o.limitMb <= 0) return () => {};
  watched.set(pid, { pid, limitBytes: o.limitMb * 1048576, kind: o.kind, projectId: o.projectId, onExceed: o.onExceed, peak: 0 });
  if (!timer) { timer = setInterval(() => void tick(), INTERVAL_MS); timer.unref?.(); }
  return () => {
    watched.delete(pid);
    if (!watched.size && timer) { clearInterval(timer); timer = null; }
  };
}
