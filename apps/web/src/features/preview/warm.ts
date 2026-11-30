import { getFontPack } from "~/features/fonts/fontPack";
import { requestIdle } from "~/lib/idle";
import { bootDispatch, bootLog, handleBootMessage, useBoot } from "./bootStore";
import { fontSet } from "./sources";
import { getCompilerModule } from "./wasmBroker";
import type { FromWorker, ToWorker } from "./protocol";

/** A compile worker that gets the compiler from the page's single download (see wasmBroker.ts). */
export function createCompileWorker(): Worker {
  const w = new Worker(new URL("./compile.worker.ts", import.meta.url), { type: "module" });
  w.postMessage({ t: "module-pending" } satisfies ToWorker); // first message: the worker waits for the page instead of downloading
  getCompilerModule().then((module) => w.postMessage({ t: "module", module } satisfies ToWorker), () => w.postMessage({ t: "module-failed" } satisfies ToWorker));
  return w;
}

let warm: Worker | null = null;

/**
 * Starts the compiler download (and the default fonts) before any project is open: on the home page after idle, so
 * the 28 MB wasm arrives while the user is still choosing a project. The workspace's engine adopts this worker.
 */
export function warmCompiler(): void {
  if (warm) return;
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (conn?.saveData || conn?.effectiveType === "slow-2g" || conn?.effectiveType === "2g") return; // on demand: the workspace shows the download's progress
  const w = createCompileWorker();
  warm = w;
  w.onmessage = (e: MessageEvent<FromWorker>) => { handleBootMessage(e.data); };
  w.onerror = (e) => bootDispatch({ t: "fail", step: "compiler", at: Date.now(), error: { reason: e.message || "The preview worker failed to start" } });
  bootLog.page("warming the compiler (page load)");
  const send = (m: ToWorker) => w.postMessage(m);
  send({ t: "warm", fonts: [] });
  void getFontPack().then((p) => { if (warm === w) send({ t: "warm", fonts: fontSet(p.fonts, [], []), fontNote: p.error }); });
}

/** The warmed worker, once; the caller owns it from here. */
export function takeWarmWorker(): Worker | null {
  const w = warm;
  warm = null;
  if (!w) return null;
  // keep only a worker that is making progress: a failed download starts over
  const compiler = useBoot.getState().state.steps.compiler.status;
  if (compiler === "failed") { w.terminate(); return null; }
  w.onmessage = null;
  return w;
}

/** Schedules the warm-up when the browser is idle (or after a second where there is no idle callback). */
export function warmCompilerWhenIdle() {
  const run = () => warmCompiler();
  requestIdle(run, 2000);
}
