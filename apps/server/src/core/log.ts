type Level = "debug" | "info" | "warn" | "error";
const ORDER: Record<Level, number> = { debug: 0, info: 1, warn: 2, error: 3 };
const threshold = ORDER[(process.env.LOG_LEVEL as Level) in ORDER ? (process.env.LOG_LEVEL as Level) : "info"];

/** Minimal structured (JSON-lines) logger. */
function emit(level: Level, msg: string, fields?: Record<string, unknown>) {
  if (ORDER[level] < threshold || process.env.LOG_SILENT) return;
  const line: Record<string, unknown> = { ts: new Date().toISOString(), level, msg };
  for (const [k, v] of Object.entries(fields ?? {})) line[k] = v instanceof Error ? { name: v.name, message: v.message, stack: v.stack } : v;
  (level === "error" || level === "warn" ? console.error : console.log)(JSON.stringify(line));
}

export const log = {
  debug: (msg: string, f?: Record<string, unknown>) => emit("debug", msg, f),
  info: (msg: string, f?: Record<string, unknown>) => emit("info", msg, f),
  warn: (msg: string, f?: Record<string, unknown>) => emit("warn", msg, f),
  error: (msg: string, f?: Record<string, unknown>) => emit("error", msg, f),
};
