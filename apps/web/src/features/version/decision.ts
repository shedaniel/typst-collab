/** When to tell people the app was redeployed. Pure, so the rules are tested without a browser. */

export const SNOOZE_MS = 30 * 60_000;
/** A tab hidden at least this long is re-checked when it comes back. */
export const HIDDEN_RECHECK_MS = 60_000;
/** The periodic check. */
export const POLL_MS = 5 * 60_000;
/** How long to wait for the socket to drain before reloading. */
export const FLUSH_CAP_MS = 3_000;

export interface Decision {
  /** `__BUILD_ID__` of the running page. */
  current: string;
  /** `build` from /api/health: null when unknown (dev server, no build-id.txt, request failed). */
  server: string | null;
  now: number;
  snoozedUntil: number;
  /** A chunk or preload failed since the last "Later": the running JS is already stale, so snoozing is overridden. */
  chunkFailure: boolean;
}

export function updateAvailable(d: Decision): boolean {
  if (!d.current || d.current === "dev") return false;
  if (!d.server) return false;
  if (d.server === d.current) return false;
  if (d.chunkFailure) return true;
  return d.now >= d.snoozedUntil;
}

export const shouldRecheckOnVisible = (hiddenAt: number | null, now: number) => hiddenAt != null && now - hiddenAt > HIDDEN_RECHECK_MS;

const CHUNK_PATTERNS = [
  /failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /importing a module script failed/i,
  /loading (css )?chunk [\w-]+ failed/i,
  /unable to preload css/i,
];

/** Errors a stale page gets when a lazily loaded chunk no longer exists on the server. */
export function isChunkLoadError(e: unknown): boolean {
  if (!e) return false;
  const err = e as { name?: unknown; message?: unknown };
  if (err.name === "ChunkLoadError") return true;
  const msg = typeof err.message === "string" ? err.message : typeof e === "string" ? e : "";
  return CHUNK_PATTERNS.some((re) => re.test(msg));
}
