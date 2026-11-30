/** Provider-neutral AI-text-detector contract. A provider turns text into a normalised {@link DetectResult}; the route layer does the rest. */

export type Verdict = "human" | "mixed" | "ai";

export interface DetectResult {
  provider: string;
  /** Share of the text judged AI-written, 0-100 (one decimal at most). */
  aiPercent: number;
  verdict: Verdict;
  words: number;
  aiWords: number;
  /** Sentences the provider highlighted (capped in number and length). */
  flaggedSentences: string[];
  feedback?: string;
  checkedChars: number;
  /** ISO timestamp of the check. */
  at: string;
}

export interface Detector {
  id: string;
  label: string;
  /** Longest text one request may carry. */
  maxChars: number;
  /** Shortest text (in words) the provider accepts. */
  minWords: number;
  /** `true` = the provider's documented, authenticated API; `false` = unofficial access. */
  official: boolean;
  check(text: string, signal: AbortSignal): Promise<DetectResult>;
}

/** Why a provider call failed (mapped to HTTP statuses by the route; never carries upstream bodies or secrets). */
export type DetectFailure = "rate_limited" | "unavailable" | "timeout" | "rejected" | "bad_response";

export class DetectorError extends Error {
  constructor(readonly kind: DetectFailure, message: string, readonly upstreamStatus?: number) {
    super(message);
    this.name = "DetectorError";
  }
}

export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

/** Verdict thresholds: under 20 % reads as human, 60 % and over as AI, in between as mixed. */
export function verdictFor(aiPercent: number): Verdict {
  return aiPercent < 20 ? "human" : aiPercent >= 60 ? "ai" : "mixed";
}

const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff]/gu;
/** Whitespace-separated words; every CJK character counts as one (such text has no spaces). The web app counts the same way. */
export function countWords(text: string): number {
  const cjk = text.match(CJK)?.length ?? 0;
  return cjk + (cjk ? text.replace(CJK, " ") : text).trim().split(/\s+/).filter(Boolean).length;
}
