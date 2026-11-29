import { create } from "zustand";
import { useEffect, useState } from "react";
import compilerWasm from "@myriaddreamin/typst-ts-web-compiler/wasm?url";
import { currentSession } from "~/features/collab/current";
import { bootReduce, diagnosticsText, initialBoot, STEP_ORDER, type BootEvent, type BootState } from "./bootProgress";

/** The preview's start-up progress, shared by the worker (via messages), the engine and the UI. */
interface BootStore {
  state: BootState;
  workerLog: string[];
  mainLog: string[];
}

export const useBoot = create<BootStore>(() => ({ state: initialBoot(), workerLog: [], mainLog: [] }));

const LOG_MAX = 60;
const push = (list: string[], line: string) => (list.length >= LOG_MAX ? [...list.slice(-(LOG_MAX - 1)), line] : [...list, line]);
const stamp = () => new Date().toISOString().slice(11, 23);

export const bootLog = {
  /** A line from the page; also goes to the console with a timing prefix. */
  page(line: string) {
    console.debug(`[preview boot] ${line}`);
    useBoot.setState((s) => ({ mainLog: push(s.mainLog, `${stamp()} ${line}`) }));
  },
  worker(line: string) {
    useBoot.setState((s) => ({ workerLog: push(s.workerLog, line) }));
  },
};

export function bootDispatch(e: BootEvent) {
  const before = useBoot.getState().state;
  const after = bootReduce(before, e);
  if (after === before) return;
  useBoot.setState({ state: after });
  if (e.t === "start" || e.t === "done" || e.t === "fail") {
    const st = after.steps[e.step];
    const secs = st.startedAt != null ? `${(((st.endedAt ?? e.at) - st.startedAt) / 1000).toFixed(2)} s` : "";
    const detail = e.t === "fail" ? `: ${e.error.reason}${e.error.url ? ` ${e.error.url}` : ""}` : e.t === "done" && st.note ? `: ${st.note}` : "";
    bootLog.page(`${e.step} ${e.t === "start" ? "started" : e.t === "done" ? `done in ${secs}` : `FAILED after ${secs}`}${detail}`);
  } else if (e.t === "offline") bootLog.page(`offline mode ${e.value ? "on: compiling from the loaded document" : "off"}`);
}

/** Messages the worker sends about its own start-up (shared by the warm worker and the engine's). */
export function handleBootMessage(m: { t: string; ev?: BootEvent; line?: string }): boolean {
  if (m.t === "boot" && m.ev) { bootDispatch(m.ev); return true; }
  if (m.t === "log" && m.line) { bootLog.worker(m.line); return true; }
  return false;
}

/** A clock that ticks once a second while something is still starting, so "slow" warnings appear on their own. */
export function useBootClock(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [active]);
  return active ? now : Date.now();
}

export const isBooting = (s: BootState) => STEP_ORDER.some((id) => s.steps[id].status === "active");

export function collectDiagnostics(): string {
  const { state, workerLog, mainLog } = useBoot.getState();
  const session = currentSession.get();
  const ws = session?.provider.ws ?? null;
  return diagnosticsText({
    state, now: Date.now(), userAgent: navigator.userAgent, crossOriginIsolated: self.crossOriginIsolated,
    socket: session ? { status: session.connection, synced: session.isSynced, readyState: ws ? ws.readyState : null } : null,
    urls: { "compiler wasm": new URL(compilerWasm, location.origin).href, "font list": `${location.origin}/api/fonts/default`, "yjs endpoint": session ? session.provider.url : "-" },
    workerLog, mainLog,
  });
}
