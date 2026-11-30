/**
 * AI check (AI-text detector) configuration. Enabled out of the box: without `ZEROGPT_API_KEY` ZeroGPT is called the way its own web page
 * does (unofficial, may be rate limited or blocked at any time); with a key the official API is used. `AI_DETECT=off` switches it off.
 */
export interface AiDetectConfig {
  enabled: boolean;
  /** ZEROGPT_API_KEY (never logged, never sent to the browser). */
  zerogptApiKey: string | null;
  /** Requests per user and minute / hour (0 = unlimited) and requests being checked at the same time, server-wide (0 = unlimited). */
  perMin: number;
  perHour: number;
  maxConcurrent: number;
}

const intIn = (name: string, v: string | undefined, d: number, max: number) => {
  if (v === undefined || v.trim() === "") return d;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > max) throw new Error(`Invalid ${name}: ${v} (a whole number between 0 and ${max}; 0 = unlimited)`);
  return n;
};

export function loadAiDetectConfig(env: Record<string, string | undefined>): AiDetectConfig {
  const raw = (env.AI_DETECT ?? "").trim().toLowerCase();
  if (raw !== "" && !/^(on|off|true|false|1|0|yes|no)$/.test(raw)) throw new Error(`Invalid AI_DETECT: "${env.AI_DETECT}" (expected on|off)`);
  return {
    enabled: !/^(off|false|0|no)$/.test(raw),
    zerogptApiKey: env.ZEROGPT_API_KEY?.trim() ? env.ZEROGPT_API_KEY.trim() : null,
    perMin: intIn("AI_DETECT_PER_MIN", env.AI_DETECT_PER_MIN, 6, 10_000),
    perHour: intIn("AI_DETECT_PER_HOUR", env.AI_DETECT_PER_HOUR, 60, 100_000),
    maxConcurrent: intIn("AI_DETECT_MAX_CONCURRENT", env.AI_DETECT_MAX_CONCURRENT, 3, 1000),
  };
}
