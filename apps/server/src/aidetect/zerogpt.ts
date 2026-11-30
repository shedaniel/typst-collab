import { z } from "zod";
import { log } from "../core/log";
import { countWords, DetectorError, verdictFor, type DetectResult, type Detector, type FetchFn } from "./types";

export const ZEROGPT_URL = "https://api.zerogpt.com/api/detect/detectText";
export const ZEROGPT_MAX_CHARS = 15_000;
export const ZEROGPT_MIN_WORDS = 40;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_SENTENCES = 300;
const MAX_SENTENCE_CHARS = 1000;
const MAX_FEEDBACK_CHARS = 300;
/** What the zerogpt.com web page itself sends (used only without an API key). */
const BROWSER_HEADERS = {
  origin: "https://www.zerogpt.com",
  referer: "https://www.zerogpt.com/",
  "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  accept: "application/json, text/plain, */*",
};

/**
 * The upstream is untrusted: every field is optional and checked, nothing is forwarded as is. Observed shape of a real answer:
 * `{ success, code, message, data: { sentences: [], isHuman: 0, additional_feedback: "", h: [flagged sentences], hi: [], textWords: 86,
 *    aiWords: 86, fakePercentage: 100.0, specialIndexes: [], specialSentences: [], originalParagraph, feedback, detected_language } }`.
 * (`is_gpt_generated` / `is_human_written` are the names the public API documentation uses; accepted as alternatives.)
 */
const num = z.union([z.number(), z.string().trim().regex(/^-?\d+(\.\d+)?$/).transform(Number)]).pipe(z.number().finite());
const envelope = z.object({
  success: z.boolean().optional(),
  code: num.optional(),
  message: z.unknown().optional(),
  data: z.object({
    fakePercentage: num.optional(),
    is_gpt_generated: num.optional(),
    is_human_written: num.optional(),
    isHuman: num.optional(),
    textWords: num.optional(),
    aiWords: num.optional(),
    h: z.array(z.unknown()).optional(),
    feedback: z.unknown().optional(),
  }).passthrough().optional(),
}).passthrough();

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const round1 = (n: number) => Math.round(n * 10) / 10;
const cleanText = (s: string) => s.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();

/** Parse (and validate) a ZeroGPT response body into the normalised result. Throws `DetectorError("bad_response" | "rejected")`. */
export function parseZeroGptResponse(raw: unknown, checkedChars: number, inputText: string, now: Date = new Date()): DetectResult {
  const parsed = envelope.safeParse(raw);
  if (!parsed.success) throw new DetectorError("bad_response", "The detector sent an unexpected answer.");
  const { success, code, data } = parsed.data;
  if (success === false || (code !== undefined && code >= 400)) {
    if (code === 429) throw new DetectorError("rate_limited", "The detector is rate limiting.", 429);
    throw new DetectorError("rejected", "The detector refused this text.");
  }
  if (!data) throw new DetectorError("bad_response", "The detector sent an unexpected answer.");
  let ai: number | undefined = data.fakePercentage ?? data.is_gpt_generated;
  if (ai === undefined && data.is_human_written !== undefined) ai = 100 - data.is_human_written;
  if (ai === undefined && data.isHuman !== undefined) ai = 100 - data.isHuman;
  if (ai === undefined) throw new DetectorError("bad_response", "The detector's answer had no score.");
  const aiPercent = round1(clamp(ai, 0, 100));
  const words = Math.max(0, Math.round(data.textWords ?? countWords(inputText)));
  const aiWords = clamp(Math.round(data.aiWords ?? (words * aiPercent) / 100), 0, words);
  const seen = new Set<string>();
  const flaggedSentences: string[] = [];
  for (const s of data.h ?? []) {
    if (typeof s !== "string") continue;
    const t = cleanText(s).slice(0, MAX_SENTENCE_CHARS);
    if (!t || seen.has(t)) continue;
    seen.add(t);
    flaggedSentences.push(t);
    if (flaggedSentences.length >= MAX_SENTENCES) break;
  }
  const feedback = typeof data.feedback === "string" ? cleanText(data.feedback).slice(0, MAX_FEEDBACK_CHARS) : "";
  return { provider: "zerogpt", aiPercent, verdict: verdictFor(aiPercent), words, aiWords, flaggedSentences, ...(feedback ? { feedback } : {}), checkedChars, at: now.toISOString() };
}

/** Read at most `max` bytes of a response body (the answer of an untrusted server); `null` when it is bigger. */
async function readCapped(res: Response, max: number): Promise<string | null> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) return null;
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) { await reader.cancel().catch(() => undefined); return null; }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.byteLength; }
  return new TextDecoder().decode(all);
}

export interface ZeroGptOptions {
  /** `ZEROGPT_API_KEY`: the official, supported path (`ApiKey` header). Without it the unofficial browser-like request is used. */
  apiKey: string | null;
  fetch?: FetchFn;
  url?: string;
}

export function createZeroGpt(opts: ZeroGptOptions): Detector {
  const doFetch: FetchFn = opts.fetch ?? ((u, i) => fetch(u, i));
  const url = opts.url ?? ZEROGPT_URL;
  const official = !!opts.apiKey;
  return {
    id: "zerogpt",
    label: "ZeroGPT",
    maxChars: ZEROGPT_MAX_CHARS,
    minWords: ZEROGPT_MIN_WORDS,
    official,
    async check(text, signal) {
      let res: Response;
      try {
        res = await doFetch(url, {
          method: "POST",
          headers: { "content-type": "application/json", ...(official ? { ApiKey: opts.apiKey!, accept: "application/json" } : BROWSER_HEADERS) },
          body: JSON.stringify({ input_text: text }),
          redirect: "error", // a fixed host: never follow a redirect elsewhere
          signal,
        });
      } catch (e) {
        const name = (e as { name?: string })?.name;
        if (name === "TimeoutError" || name === "AbortError") throw new DetectorError("timeout", "The detector did not answer in time.");
        throw new DetectorError("unavailable", "Could not reach the detector.");
      }
      const status = res.status;
      if (status === 429) { await res.body?.cancel().catch(() => undefined); throw new DetectorError("rate_limited", "The detector is rate limiting.", status); }
      if (status >= 500) { await res.body?.cancel().catch(() => undefined); throw new DetectorError("unavailable", "The detector is unavailable.", status); }
      if (status === 401 || status === 403) {
        await res.body?.cancel().catch(() => undefined);
        log.warn("ai-check: upstream refused the request", { provider: "zerogpt", status, official });
        throw new DetectorError("unavailable", official ? "The detector refused the server's API key." : "The detector refused the request (unofficial access may be blocked).", status);
      }
      if (status < 200 || status >= 300) { await res.body?.cancel().catch(() => undefined); throw new DetectorError("rejected", "The detector refused this text.", status); }
      let body: string | null;
      try { body = await readCapped(res, MAX_RESPONSE_BYTES); } catch (e) {
        const name = (e as { name?: string })?.name;
        throw new DetectorError(name === "TimeoutError" || name === "AbortError" ? "timeout" : "unavailable", "The detector's answer was interrupted.");
      }
      if (body === null) throw new DetectorError("bad_response", "The detector's answer was too large.");
      let data: unknown;
      try { data = JSON.parse(body); } catch { throw new DetectorError("bad_response", "The detector sent an unexpected answer."); }
      return parseZeroGptResponse(data, text.length, text);
    },
  };
}
