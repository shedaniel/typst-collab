/*
 * Crash handling for the compile worker (pure, tested).
 *
 * A wasm trap (Rust panic, out of memory) or a JS exception thrown through a wasm frame leaves the instance poisoned:
 * RefCell borrow flags stay set, so every later call fails with wasm-bindgen's "recursive use of an object detected".
 * Such an instance must never be used again: the engine replaces the whole worker (= a fresh wasm instance).
 */

/** Errors after which the compiler instance cannot be trusted any more. Ordinary Typst errors are not among them. */
export function isFatalWasmError(e: unknown): boolean {
  if (typeof WebAssembly !== "undefined" && e instanceof WebAssembly.RuntimeError) return true;
  const msg = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
  return /recursive use of an object|already (mutably )?borrowed|unreachable|memory access out of bounds|out of memory|null pointer passed to rust|attempted to take ownership|RuntimeError|panicked/i.test(msg);
}

/**
 * Automatic restarts with exponential backoff, at most `max` within `windowMs`; after that the user decides
 * (Retry), which also resets the budget.
 */
export class RecoveryPolicy {
  private attempts: number[] = [];
  constructor(private readonly max = 3, private readonly windowMs = 60_000, private readonly baseMs = 400) {}

  /** Delay before the next automatic restart, or null when the budget is used up. */
  next(now: number): number | null {
    this.attempts = this.attempts.filter((t) => now - t < this.windowMs);
    if (this.attempts.length >= this.max) return null;
    const delay = this.baseMs * 2 ** this.attempts.length;
    this.attempts.push(now);
    return delay;
  }

  reset() { this.attempts = []; }
}

/** A fixed-size log of the last wasm entries/exits, to see what was running when an instance broke. */
export class WasmTrace {
  private ring: string[] = [];
  private depth = 0;
  private seq = 0;
  constructor(private readonly size = 50) {}

  private push(line: string) {
    this.ring.push(`#${++this.seq} ${line}`);
    if (this.ring.length > this.size) this.ring.shift();
  }

  /**
   * Runs a call into the wasm object, recording entry/exit. A second entry while one is in flight (possible only
   * if an `await` or a callback re-enters) is recorded and refused instead of corrupting the instance.
   */
  async run<T>(op: string, fn: () => T | Promise<T>): Promise<T> {
    if (this.depth > 0) {
      this.push(`OVERLAP ${op} (depth ${this.depth})`);
      throw new Error(`internal: overlapping compiler call "${op}"`);
    }
    this.depth++;
    this.push(`> ${op}`);
    try {
      const r = await fn();
      this.push(`< ${op}`);
      return r;
    } catch (e) {
      this.push(`! ${op}: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200));
      throw e;
    } finally {
      this.depth--;
    }
  }

  /** A JS callback that wasm made (package registry); records it, never lets it throw back into wasm. */
  callback<T>(op: string, fn: () => T, fallback: T): T {
    try { return fn(); }
    catch (e) { this.push(`cb ${op} threw (swallowed): ${e instanceof Error ? e.message : String(e)}`.slice(0, 200)); return fallback; }
  }

  note(line: string) { this.push(line); }
  lines(): string[] { return [...this.ring]; }
}
