import { spawn } from "node:child_process";
import { childEnv } from "./child-env";
import { watchMemory, type WatchKind } from "./memwatch";

export interface ExecResult {
  code: number | null;
  stdout: Buffer;
  stderr: string;
  timedOut: boolean;
  /** stdout/stderr hit the capture limit and were truncated */
  truncated: boolean;
  /** The watchdog killed it for exceeding `memory.limitMb` (the RSS it was at). */
  memoryKilled?: number;
}

export interface ExecOptions {
  cwd: string;
  env?: Record<string, string | undefined>;
  /** Written to the child's stdin (then closed); stdin is ignored when absent. */
  input?: string;
  timeoutMs: number;
  /** Max bytes captured per stream (default 8 MiB). */
  maxBytes?: number;
  /** Aborting kills the process group at once (the caller discards the result). */
  signal?: AbortSignal;
  /** Kill the process group when its resident memory passes `limitMb` (`memoryKilled` in the result; see memwatch.ts). */
  memory?: { limitMb: number; kind: WatchKind; projectId?: string };
}

/** Kill a detached child and everything it spawned (the child leads its own process group). */
export function killTree(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
}

/** Run a command to completion with a hard timeout (process-group SIGKILL). Never throws for non-zero exits; rejects only if the binary cannot be spawned. */
export function exec(bin: string, args: string[], opts: ExecOptions): Promise<ExecResult> {
  const maxBytes = opts.maxBytes ?? 8 * 1024 * 1024;
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      cwd: opts.cwd,
      env: opts.env ?? childEnv(),
      stdio: [opts.input !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
      detached: true,
    });
    if (opts.input !== undefined && child.stdin) {
      child.stdin.on("error", () => { /* child exited before reading everything */ });
      child.stdin.end(opts.input);
    }
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let outBytes = 0;
    let errBytes = 0;
    let truncated = false;
    let timedOut = false;

    const collect = (chunks: Buffer[], size: number, chunk: Buffer): number => {
      if (size >= maxBytes) {
        truncated = true;
        return size;
      }
      const room = maxBytes - size;
      chunks.push(chunk.length > room ? chunk.subarray(0, room) : chunk);
      if (chunk.length > room) truncated = true;
      return size + Math.min(chunk.length, room);
    };
    child.stdout!.on("data", (c: Buffer) => (outBytes = collect(out, outBytes, c)));
    child.stderr!.on("data", (c: Buffer) => (errBytes = collect(err, errBytes, c)));

    let memoryKilled: number | undefined;
    const unwatch = watchMemory(child.pid, { ...opts.memory, limitMb: opts.memory?.limitMb, kind: opts.memory?.kind ?? "compile", onExceed: (rss) => { memoryKilled = rss; } });
    const onAbort = () => killTree(child.pid);
    if (opts.signal?.aborted) onAbort(); else opts.signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
    }, opts.timeoutMs);

    child.once("error", (e) => {
      clearTimeout(timer);
      unwatch();
      opts.signal?.removeEventListener("abort", onAbort);
      reject(e);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      unwatch();
      opts.signal?.removeEventListener("abort", onAbort);
      // The group may still hold orphans (e.g. after a crash); make sure nothing lingers.
      killTree(child.pid);
      resolve({ code, stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString("utf8"), timedOut, truncated, ...(memoryKilled !== undefined ? { memoryKilled } : {}) });
    });
  });
}
