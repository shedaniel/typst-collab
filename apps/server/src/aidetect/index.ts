import type { Context, Hono } from "hono";
import { z } from "zod";
import type { AppContext } from "../context";
import { authOf } from "../auth";
import { AppError, RateLimitedError, TooLargeError, ValidationError } from "../core/errors";
import { serverOf } from "../core/http";
import { log } from "../core/log";
import type { AiDetectConfig } from "./config";
import { countWords, DetectorError, type Detector, type FetchFn } from "./types";
import { createZeroGpt } from "./zerogpt";

export { loadAiDetectConfig, type AiDetectConfig } from "./config";
export type { DetectResult, Detector, Verdict } from "./types";

/** JSON body cap of `POST /api/projects/:id/ai-check` (15,000 characters of any script plus JSON escaping fit comfortably). */
export const AI_CHECK_BODY_BYTES = 64 * 1024;
export const AI_CHECK_TIMEOUT_MS = 20_000;

/** What `GET /api/config` tells the SPA (no secrets). */
export interface AiDetectInfo {
  enabled: boolean;
  /** Default provider id (the only one for now). */
  provider: string;
  label: string;
  maxChars: number;
  minWords: number;
  /** `true`: official API with a key; `false`: unofficial keyless access. */
  official: boolean;
}

/** Providers are registered here; add GPTZero/Sapling-style ones (with their own API-key variables) next to ZeroGPT. */
export function createRegistry(config: AiDetectConfig, fetchFn?: FetchFn): Map<string, Detector> {
  const registry = new Map<string, Detector>();
  if (!config.enabled) return registry;
  const zero = createZeroGpt({ apiKey: config.zerogptApiKey, fetch: fetchFn });
  registry.set(zero.id, zero);
  return registry;
}

/** The public description of the feature (also used by `/api/config`, which has no registry at hand). */
export function aiDetectInfo(config: AiDetectConfig): AiDetectInfo {
  const d = [...createRegistry(config).values()][0];
  return d
    ? { enabled: true, provider: d.id, label: d.label, maxChars: d.maxChars, minWords: d.minWords, official: d.official }
    : { enabled: false, provider: "zerogpt", label: "ZeroGPT", maxChars: 15_000, minWords: 40, official: false };
}

/** Read a request body of at most `max` bytes (413 beyond it, without buffering the rest). */
async function readCapped(req: Request, max: number): Promise<string> {
  const declared = Number(req.headers.get("content-length"));
  const tooLarge = () => new TooLargeError(`The request is larger than ${Math.round(max / 1024)} KB.`);
  if (Number.isFinite(declared) && declared > max) throw tooLarge();
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) { await reader.cancel().catch(() => undefined); throw tooLarge(); }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.byteLength; }
  return new TextDecoder().decode(all);
}

const body = z.object({ provider: z.string().max(40).optional(), text: z.string() });

/**
 * AI check: `POST /api/projects/:id/ai-check { provider?, text }` -> DetectResult. Needs `project:edit` (route policy; viewers, commenters,
 * read-only guests get 403 from the guard before the handler runs). The text is relayed to the detector and never stored or logged.
 */
export function mountAiDetect(app: Hono, ctx: AppContext, opts: { fetch?: FetchFn } = {}) {
  const config = ctx.config.aiDetect;
  const auth = authOf(ctx);
  const registry = createRegistry(config, opts.fetch);
  const first = [...registry.values()][0];
  if (!first) log.info("ai check: disabled (AI_DETECT=off)");
  else if (first.official) log.info("ai check: enabled with the official ZeroGPT API (ZEROGPT_API_KEY set)", { provider: first.id });
  else log.info("ai check: enabled WITHOUT an API key: ZeroGPT is called the way its web page does. This is unofficial and may be rate limited or blocked at any time; set ZEROGPT_API_KEY for the supported API, or AI_DETECT=off to disable the feature.", { provider: first.id });
  let inFlight = 0;

  app.post("/api/projects/:id/ai-check", async (c: Context) => {
    const projectId = c.req.param("id")!;
    if (!registry.size) throw new AppError(404, "ai_detect_disabled", "AI check is not enabled on this server.");
    let raw: unknown;
    try { raw = JSON.parse(await readCapped(c.req.raw, AI_CHECK_BODY_BYTES)); } catch (e) {
      if (e instanceof AppError) throw e;
      throw new ValidationError("Request body must be valid JSON");
    }
    const parsed = body.safeParse(raw);
    if (!parsed.success) throw new ValidationError(parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
    const detector = registry.get(parsed.data.provider ?? first!.id);
    if (!detector) throw new AppError(400, "unknown_provider", `Unknown detector "${parsed.data.provider}". Available: ${[...registry.keys()].join(", ")}.`);
    const text = parsed.data.text.trim();
    if (text.length > detector.maxChars) {
      throw new AppError(413, "text_too_long", `${detector.label} checks at most ${detector.maxChars.toLocaleString("en-US")} characters at a time (this text has ${text.length.toLocaleString("en-US")}). Check a shorter part.`, { maxChars: detector.maxChars, chars: text.length });
    }
    const words = countWords(text);
    if (words < detector.minWords) {
      throw new AppError(422, "too_short", `${detector.label} needs at least ${detector.minWords} words (this text has ${words}).`, { minWords: detector.minWords, words });
    }

    // per-user budget (also in `none` mode: it protects the third-party service and this server's address), then the global concurrency cap
    const principal = c.get("principal");
    const key = auth.limits.rateKey(principal);
    if (config.perMin > 0) {
      const r = auth.rates.hit(`ai:min:${key}`, config.perMin, 60_000);
      if (!r.ok) throw new RateLimitedError(`AI check limit reached. Try again in ${r.retryAfterSec} seconds.`, r.retryAfterSec, "rate_limited_ai");
    }
    if (config.perHour > 0) {
      const r = auth.rates.hit(`ai:hour:${key}`, config.perHour, 3_600_000);
      if (!r.ok) throw new RateLimitedError(`AI check hourly limit reached. Try again in ${Math.ceil(r.retryAfterSec / 60)} minutes.`, r.retryAfterSec, "rate_limited_ai");
    }
    if (config.maxConcurrent > 0 && inFlight >= config.maxConcurrent) {
      throw new AppError(503, "busy", "Several checks are running right now. Try again in a few seconds.", { retryAfterSec: 5 });
    }

    const ip = auth.clientIp(c.req.raw, serverOf(c));
    auth.audit.log({ kind: "ai_check", actorUserId: principal.userId ?? null, ip, target: projectId, detail: { provider: detector.id, chars: text.length } }); // never the text
    inFlight++;
    const t0 = performance.now();
    try {
      const result = await detector.check(text, AbortSignal.any([AbortSignal.timeout(AI_CHECK_TIMEOUT_MS), c.req.raw.signal]));
      log.info("ai-check", { provider: detector.id, project: projectId, chars: text.length, status: 200, ms: Math.round(performance.now() - t0) });
      return c.json(result);
    } catch (e) {
      if (!(e instanceof DetectorError)) throw e;
      log.warn("ai-check failed", { provider: detector.id, project: projectId, chars: text.length, failure: e.kind, upstreamStatus: e.upstreamStatus, ms: Math.round(performance.now() - t0) });
      switch (e.kind) {
        case "rate_limited": throw new AppError(429, "detector_rate_limited", "The detector is rate limiting; try again in a minute.", { retryAfterSec: 60 });
        case "timeout": throw new AppError(502, "detector_timeout", `${detector.label} did not answer in time. Try again in a moment.`);
        case "rejected": throw new AppError(422, "detector_rejected", `${detector.label} could not check this text. Try a different passage.`);
        case "bad_response": throw new AppError(502, "detector_bad_response", `${detector.label} sent an answer this server could not read. Try again later.`);
        default: throw new AppError(502, "detector_unavailable", `${detector.label} is not available right now. Try again later.`);
      }
    } finally {
      inFlight--;
    }
  });
}
