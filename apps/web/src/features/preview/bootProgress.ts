/**
 * What the preview is waiting for while it starts, as plain data. The worker and the engine report events; a reducer
 * keeps one record per step; the UI derives labels and "this is taking long" warnings from the clock. Pure, so the
 * timeout rules are unit-tested without a browser.
 */

export type StepId = "connect" | "compiler" | "fonts" | "assets" | "compile";
export type StepStatus = "waiting" | "active" | "done" | "failed";

export interface StepError {
  reason: string;
  url?: string;
  status?: number;
  /** Bytes that had arrived when it failed. */
  received?: number;
}

export interface Step {
  id: StepId;
  status: StepStatus;
  startedAt: number | null;
  endedAt: number | null;
  /** Last time bytes or files advanced. */
  lastProgressAt: number | null;
  received: number;
  total: number | null;
  files: { done: number; total: number; failed: number } | null;
  note: string | null;
  error: StepError | null;
}

export interface BootState {
  steps: Record<StepId, Step>;
  /** The project socket never synced, but the document is here: compiling from what is loaded. */
  offline: boolean;
  /** Where the page loaded; for "ready in 4.2 s". */
  startedAt: number;
}

export type BootEvent =
  | { t: "start"; step: StepId; at: number; total?: number | null; files?: { total: number } | null; note?: string | null }
  | { t: "progress"; step: StepId; at: number; received?: number; total?: number | null; files?: { done: number; total: number; failed: number } | null; note?: string | null }
  | { t: "done"; step: StepId; at: number; note?: string | null }
  | { t: "fail"; step: StepId; at: number; error: StepError }
  | { t: "note"; step: StepId; note: string | null }
  | { t: "reset"; at: number; keep?: StepId[] }
  | { t: "offline"; value: boolean };

export const STEP_ORDER: StepId[] = ["connect", "compiler", "fonts", "assets", "compile"];

const blank = (id: StepId): Step => ({ id, status: "waiting", startedAt: null, endedAt: null, lastProgressAt: null, received: 0, total: null, files: null, note: null, error: null });

export const initialBoot = (at = Date.now()): BootState => ({
  steps: Object.fromEntries(STEP_ORDER.map((id) => [id, blank(id)])) as Record<StepId, Step>,
  offline: false,
  startedAt: at,
});

export function bootReduce(s: BootState, e: BootEvent): BootState {
  if (e.t === "offline") return s.offline === e.value ? s : { ...s, offline: e.value };
  if (e.t === "reset") {
    const keep = new Set(e.keep ?? []);
    const next = initialBoot(e.at);
    for (const id of keep) next.steps[id] = s.steps[id];
    return next;
  }
  const cur = s.steps[e.step];
  let step: Step;
  switch (e.t) {
    case "start":
      // a second start (retry) restarts the clock; a start after done is ignored (warm worker, repeated sync)
      if (cur.status === "done") return s;
      step = { ...blank(e.step), status: "active", startedAt: e.at, lastProgressAt: e.at, total: e.total ?? null, files: e.files ? { done: 0, failed: 0, ...e.files } : null, note: e.note ?? null };
      break;
    case "progress": {
      if (cur.status === "done") return s;
      const received = e.received ?? cur.received;
      const filesDone = e.files ? e.files.done + e.files.failed : cur.files ? cur.files.done + cur.files.failed : 0;
      const prevDone = cur.files ? cur.files.done + cur.files.failed : 0;
      const advanced = received > cur.received || filesDone > prevDone;
      step = {
        ...cur,
        status: cur.status === "waiting" ? "active" : cur.status,
        startedAt: cur.startedAt ?? e.at,
        received,
        total: e.total !== undefined ? e.total : cur.total,
        files: e.files ?? cur.files,
        note: e.note !== undefined ? e.note : cur.note,
        lastProgressAt: advanced ? e.at : cur.lastProgressAt ?? e.at,
        error: null,
      };
      break;
    }
    case "done":
      step = { ...cur, status: "done", startedAt: cur.startedAt ?? e.at, endedAt: e.at, note: e.note !== undefined ? e.note : cur.note, error: null, total: cur.total && cur.received > cur.total ? cur.received : cur.total };
      break;
    case "fail":
      step = { ...cur, status: "failed", startedAt: cur.startedAt ?? e.at, endedAt: e.at, error: e.error };
      break;
    case "note":
      step = { ...cur, note: e.note };
      break;
  }
  return { ...s, steps: { ...s.steps, [e.step]: step } };
}

/* ------------------------------------------------------------------ timing */

export interface Rule { /** show "still working… slow connection?" */ slowMs: number; /** show the cause, with Retry (the step keeps going) */ stalledMs: number }

/** How long each wait may take before the UI says so. Nothing is aborted: slow is not failed. */
export const RULES: Record<StepId, Rule> = {
  connect: { slowMs: 4_000, stalledMs: 10_000 },
  compiler: { slowMs: 8_000, stalledMs: 30_000 },
  fonts: { slowMs: 8_000, stalledMs: 30_000 },
  assets: { slowMs: 8_000, stalledMs: 30_000 },
  compile: { slowMs: 10_000, stalledMs: 30_000 },
};

/** No bytes for this long while "active" means the connection is stuck, not slow. */
export const NO_DATA_MS = 12_000;

export type Health = "ok" | "slow" | "stalled" | "failed";

export function stepHealth(step: Step, now: number, rules: Record<StepId, Rule> = RULES): Health {
  if (step.status === "failed") return "failed";
  if (step.status !== "active" || step.startedAt == null) return "ok";
  const elapsed = now - step.startedAt;
  const quiet = now - (step.lastProgressAt ?? step.startedAt);
  const rule = rules[step.id];
  if (elapsed >= rule.stalledMs || (step.id !== "connect" && quiet >= NO_DATA_MS && elapsed >= NO_DATA_MS)) return "stalled";
  if (elapsed >= rule.slowMs) return "slow";
  return "ok";
}

/* ------------------------------------------------------------------ wording */

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} kB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

const MB = 1024 * 1024;
/** "11.2 / 28.3 MB" when both are megabytes, else each with its own unit. */
export function bytesOf(received: number, total: number | null): string {
  if (!total) return formatBytes(received);
  return total >= MB ? `${(received / MB).toFixed(1)} / ${(total / MB).toFixed(1)} MB` : `${formatBytes(received)} / ${formatBytes(total)}`;
}

const TITLES: Record<StepId, { waiting: string; active: string; done: string }> = {
  connect: { waiting: "Connect to the project", active: "Connecting to the project", done: "Connected to the project" },
  compiler: { waiting: "Download the compiler", active: "Downloading the compiler", done: "Compiler ready" },
  fonts: { waiting: "Load fonts", active: "Loading fonts", done: "Fonts loaded" },
  assets: { waiting: "Load assets", active: "Loading assets", done: "Assets loaded" },
  compile: { waiting: "Compile", active: "Compiling", done: "Compiled" },
};

/** "Downloading the compiler (11.2 / 28.3 MB)" */
export function stepLabel(step: Step): string {
  const t = TITLES[step.id];
  if (step.status === "waiting") return t.waiting;
  if (step.status === "done") return step.id === "fonts" && step.files?.failed ? `${t.done} (${step.files.failed} unavailable)` : t.done;
  if (step.status === "failed") return `${t.active} failed`;
  const bits: string[] = [];
  if (step.files && step.files.total > 0) bits.push(`${step.files.done + step.files.failed} / ${step.files.total} files`);
  if (step.received > 0 || (step.total && step.id !== "connect")) {
    bits.push(bytesOf(step.received, step.total));
  }
  return bits.length ? `${t.active} (${bits.join(", ")})` : `${t.active}`;
}

export function percentOf(step: Step): number | null {
  if (step.status === "done") return 1;
  if (step.total && step.total > 0) return Math.min(1, step.received / step.total);
  if (step.files && step.files.total > 0) return Math.min(1, (step.files.done + step.files.failed) / step.files.total);
  return null;
}

/** The sentence under a step that is slow or stalled: what is slow and what we know about it. */
export function healthMessage(step: Step, now: number, health: Health): string | null {
  if (health === "ok") return null;
  if (health === "failed") return step.error ? `${step.error.reason}${step.error.url ? ` (${step.error.url})` : ""}` : "Failed";
  const secs = Math.round((now - (step.startedAt ?? now)) / 1000);
  const quiet = Math.round((now - (step.lastProgressAt ?? step.startedAt ?? now)) / 1000);
  if (health === "slow") return "Still working… slow connection?";
  if (step.id === "connect") return `The project connection has not synced after ${secs} s${step.note ? ` (${step.note})` : ""}. Your document is shown once it arrives.`;
  if (step.id === "compile") return `The first compile has taken ${secs} s. Packages download on first use, so a slow connection to the package server can do this.`;
  if (step.received > 0 && quiet < NO_DATA_MS / 1000) return `Taking longer than expected: ${formatBytes(step.received)}${step.total ? ` of ${formatBytes(step.total)}` : ""} after ${secs} s. Still going, slow connection?`;
  if (step.received > 0) return `No data for ${quiet} s (${formatBytes(step.received)}${step.total ? ` of ${formatBytes(step.total)}` : ""} received). The connection may be stuck.`;
  return `No response after ${secs} s${step.note ? ` (${step.note})` : ""}. The server may be unreachable.`;
}

export interface Summary {
  /** the step to talk about: the failed one, else the stalled one, else the one in progress */
  focus: Step | null;
  health: Health;
  /** one short line for the status chip */
  chip: string;
}

export function summarize(s: BootState, now: number): Summary {
  const steps = STEP_ORDER.map((id) => s.steps[id]);
  const failed = steps.find((x) => x.status === "failed");
  if (failed) return { focus: failed, health: "failed", chip: "Preview failed to start" };
  const stalled = steps.find((x) => stepHealth(x, now) === "stalled");
  const active = steps.find((x) => x.status === "active");
  const focus = stalled ?? active ?? null;
  const health = focus ? stepHealth(focus, now) : "ok";
  const chip = !focus ? "Starting typesetter" : chipText(focus);
  return { focus, health, chip };
}

function chipText(step: Step): string {
  const pct = percentOf(step);
  const base = TITLES[step.id].active.replace(/ the (project|compiler)$/, (_m, w: string) => ` ${w === "project" ? "to the project" : "compiler"}`).replace(/^Connecting to the project$/, "Connecting");
  if (step.id === "compiler" && pct != null) return `Compiler ${Math.round(pct * 100)}%`;
  if (step.id === "fonts" && step.files) return `Fonts ${step.files.done + step.files.failed}/${step.files.total}`;
  return base === "Connecting to the project" ? "Connecting" : step.id === "connect" ? "Connecting" : base;
}

/* ------------------------------------------------------------- diagnostics */

export interface DiagnosticsInput {
  state: BootState;
  now: number;
  userAgent: string;
  crossOriginIsolated: boolean;
  socket: { status: string; synced: boolean; readyState: number | null } | null;
  urls: Record<string, string>;
  workerLog: string[];
  mainLog: string[];
}

export function diagnosticsText(d: DiagnosticsInput): string {
  const lines: string[] = [];
  lines.push(`typst-collab preview boot diagnostics, ${new Date(d.now).toISOString()}`);
  lines.push(`user agent: ${d.userAgent}`);
  lines.push(`crossOriginIsolated: ${d.crossOriginIsolated}`);
  lines.push(`yjs socket: ${d.socket ? `${d.socket.status}, synced=${d.socket.synced}, readyState=${d.socket.readyState ?? "none"}` : "no session"}${d.state.offline ? " (compiling offline)" : ""}`);
  for (const [k, v] of Object.entries(d.urls)) lines.push(`${k}: ${v}`);
  lines.push("", "steps:");
  for (const id of STEP_ORDER) {
    const st = d.state.steps[id];
    const secs = st.startedAt != null ? `${(((st.endedAt ?? d.now) - st.startedAt) / 1000).toFixed(1)} s` : "-";
    const err = st.error ? ` ERROR: ${st.error.reason}${st.error.status != null ? ` [HTTP ${st.error.status}]` : ""}${st.error.url ? ` ${st.error.url}` : ""}${st.error.received != null ? ` (${st.error.received} bytes received)` : ""}` : "";
    lines.push(`  ${id.padEnd(8)} ${st.status.padEnd(7)} ${secs.padStart(8)}  ${stepLabel(st)}${st.note ? ` | ${st.note}` : ""}${err}`);
  }
  lines.push("", "worker log (last 20):", ...d.workerLog.slice(-20).map((l) => `  ${l}`));
  lines.push("", "page log (last 20):", ...d.mainLog.slice(-20).map((l) => `  ${l}`));
  return lines.join("\n");
}
