/** Process-wide resource limits that apply in every auth mode (the per-user/-project ones live in `auth/config.ts`). */
export interface RuntimeConfig {
  /** `LSP_MAX_SESSIONS`: simultaneous tinymist processes across all users (0 = unlimited). Over the cap: websocket close 1013. */
  lspMaxSessions: number;
  /** `COMPILE_QUEUE_MAX`: compiles allowed to wait for a free slot (0 = unbounded queue). Over it: 503 `busy`. */
  compileQueueMax: number;
  /** `COMPILE_QUEUE_TIMEOUT_S`: longest a compile may wait for a slot (0 = no timeout). Over it: 503 `busy`. */
  compileQueueTimeoutS: number;
  /** `WS_MAX_BUFFERED_MB`: unsent bytes tolerated per websocket/SSE peer before it is closed with 4408 `slow_consumer` (0 = no cap). */
  wsMaxBufferedMb: number;
  /** `MAX_COMPILE_MEM_MB`: resident memory of one typst child before its process group is killed (0 = unlimited). */
  maxCompileMemMb: number;
  /** `MAX_LSP_MEM_MB`: the same for one tinymist child (0 = unlimited). */
  maxLspMemMb: number;
  /** `MAX_ZIP_MB`: largest ZIP accepted for import (compressed bytes). */
  maxZipMb: number;
}

const whole = (name: string, v: string | undefined, d: number, max: number) => {
  if (v === undefined || v === "") return d;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > max) throw new Error(`Invalid ${name}: ${v} (a whole number between 0 and ${max}; 0 = unlimited)`);
  return n;
};

export function loadRuntimeConfig(env: Record<string, string | undefined>): RuntimeConfig {
  const maxZipMb = whole("MAX_ZIP_MB", env.MAX_ZIP_MB, 256, 4096);
  if (env.MAX_ZIP_MB !== undefined && env.MAX_ZIP_MB !== "" && maxZipMb < 1) throw new Error(`Invalid MAX_ZIP_MB: ${env.MAX_ZIP_MB} (at least 1)`);
  return {
    lspMaxSessions: whole("LSP_MAX_SESSIONS", env.LSP_MAX_SESSIONS, 40, 10_000),
    compileQueueMax: whole("COMPILE_QUEUE_MAX", env.COMPILE_QUEUE_MAX, 64, 100_000),
    compileQueueTimeoutS: whole("COMPILE_QUEUE_TIMEOUT_S", env.COMPILE_QUEUE_TIMEOUT_S, 45, 3600),
    wsMaxBufferedMb: whole("WS_MAX_BUFFERED_MB", env.WS_MAX_BUFFERED_MB, 8, 1024),
    maxCompileMemMb: whole("MAX_COMPILE_MEM_MB", env.MAX_COMPILE_MEM_MB, 1024, 1_000_000),
    maxLspMemMb: whole("MAX_LSP_MEM_MB", env.MAX_LSP_MEM_MB, 1536, 1_000_000),
    maxZipMb,
  };
}
