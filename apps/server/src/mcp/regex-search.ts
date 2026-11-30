import { Semaphore } from "../compile/sync";
import { ToolError } from "./helpers";

export const MAX_PATTERN_LENGTH = 200;
export const REGEX_DEADLINE_MS = 1500;
/** Lines are matched on their first characters only: backtracking cost grows with the subject, and nobody searches minified megabyte lines. */
export const MAX_LINE_CHARS = 2000;

export interface RegexSearchResult { hits: string[]; total: number }

/** At most two user regexes run at once (each one may occupy a core until its deadline); more wait briefly, then get a busy answer. */
const slots = new Semaphore(2, { maxQueue: 6, maxWaitMs: 3000, overloaded: () => new ToolError("Too many regular-expression searches are running right now; try again in a few seconds, or search for plain text.") });

/** Syntax check on the main thread (compiling a pattern never backtracks): a bad pattern is reported without spawning anything. */
export function checkPattern(source: string, flags: string): void {
  if (source.length > MAX_PATTERN_LENGTH) throw new ToolError(`Regular expressions are limited to ${MAX_PATTERN_LENGTH} characters (this one has ${source.length}); use a shorter pattern or plain text search.`);
  try { new RegExp(source, flags); } catch (e) { throw new ToolError(`Invalid regular expression: ${(e as Error).message}`); }
}

/**
 * Run a regular expression over `files` in a Worker with a hard deadline. A pattern that does not finish in time (catastrophic backtracking)
 * gets its worker terminated and a clear error; the server's event loop is never involved.
 */
export function regexSearch(source: string, flags: string, files: [string, string][], limit: number, deadlineMs = REGEX_DEADLINE_MS): Promise<RegexSearchResult> {
  checkPattern(source, flags);
  return slots.run(() => new Promise<RegexSearchResult>((resolve, reject) => {
    const worker = new Worker(new URL("./regex-worker.ts", import.meta.url).href);
    const done = (fn: () => void) => { clearTimeout(timer); worker.terminate(); fn(); };
    const timer = setTimeout(() => done(() => reject(new ToolError(`The regular expression took longer than ${deadlineMs / 1000} s and was stopped (a pattern like (a+)+ can take exponential time). Simplify it, avoid nested quantifiers, or search for plain text.`))), deadlineMs);
    worker.onmessage = (e: MessageEvent<{ ok: boolean; hits?: string[]; total?: number; error?: string }>) => done(() => e.data.ok ? resolve({ hits: e.data.hits!, total: e.data.total! }) : reject(new ToolError(`Invalid regular expression: ${e.data.error}`)));
    worker.onerror = (e) => done(() => reject(new ToolError(`The search failed: ${e.message}`)));
    worker.postMessage({ source, flags, files, limit, maxLine: MAX_LINE_CHARS });
  }));
}
