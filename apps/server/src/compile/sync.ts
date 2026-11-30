import { ClientClosedError } from "../core/errors";

export interface SemaphoreOptions {
  /** Waiters beyond this are rejected at once with `overloaded()` (undefined/0 = unbounded). */
  maxQueue?: number;
  /** A waiter that waited longer than this is rejected with `overloaded()` (undefined/0 = no timeout). */
  maxWaitMs?: number;
  overloaded?: () => Error;
}

/** Counting semaphore: at most `limit` tasks run at once, FIFO; optionally bounded queue / wait time and cancellable waiting. */
export class Semaphore {
  private active = 0;
  private waiters: (() => void)[] = [];

  constructor(private readonly limit: number, private readonly opts: SemaphoreOptions = {}) {}

  /** Tasks waiting for a slot. */
  get queued() { return this.waiters.length; }

  /** `signal`: aborting while still waiting removes the task from the queue (never started) and rejects with ClientClosedError. */
  async run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) throw new ClientClosedError();
    if (this.active >= this.limit) {
      const { maxQueue, maxWaitMs, overloaded } = this.opts;
      if (maxQueue && this.waiters.length >= maxQueue) throw overloaded?.() ?? new Error("queue full");
      await new Promise<void>((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const leave = () => { clearTimeout(timer); signal?.removeEventListener("abort", onAbort); const i = this.waiters.indexOf(slot); if (i >= 0) { this.waiters.splice(i, 1); return true; } return false; };
        const slot = () => { leave(); resolve(); }; // a slot was handed to us (already removed from the queue by shift())
        const onAbort = () => { if (leave()) reject(new ClientClosedError()); };
        this.waiters.push(slot);
        signal?.addEventListener("abort", onAbort, { once: true });
        if (maxWaitMs) timer = setTimeout(() => { if (leave()) reject(overloaded?.() ?? new Error("queue timeout")); }, maxWaitMs);
      });
    } else this.active++;
    try {
      return await fn();
    } finally {
      const next = this.waiters.shift();
      if (next) next(); // hand the slot over directly
      else this.active--;
    }
  }
}

/** One run of a coalesced job, shared by every caller that attached to it. */
interface Shared<T> {
  promise: Promise<T>;
  ctl: AbortController;
  /** Callers waiting for it; when the last one leaves (aborts) the job is aborted: skipped if not yet started, killed if running. */
  refs: number;
}

interface Slot<T> {
  running: Shared<T>;
  /** At most one follow-up run, shared by every caller that arrived while `running` was in flight. */
  queued: Shared<T> | null;
}

/**
 * Per-key coalescing for "compute from current state" jobs: callers arriving while a run is in flight cannot
 * reuse it (it may have snapshotted older state), so they all share ONE follow-up run that starts after it ends.
 * A caller may pass an AbortSignal: it then stops waiting at once (ClientClosedError), and a run nobody waits for any more is aborted.
 */
export class Coalescer<T> {
  private slots = new Map<string, Slot<T>>();

  run(key: string, fn: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) return Promise.reject(new ClientClosedError());
    const slot = this.slots.get(key);
    let shared: Shared<T>;
    if (!slot) {
      shared = this.create(fn, null);
      this.slots.set(key, { running: shared, queued: null });
      this.watch(key, shared);
    } else if (!slot.queued || slot.queued.ctl.signal.aborted) {
      // (an abandoned follow-up, aborted because every waiter left, must not be handed to a new caller: start a fresh one)
      shared = slot.queued = this.create(fn, slot.running.promise);
    } else {
      shared = slot.queued;
    }
    return this.attach(shared, signal);
  }

  private create(fn: (signal: AbortSignal) => Promise<T>, after: Promise<T> | null): Shared<T> {
    const ctl = new AbortController();
    const go = () => (ctl.signal.aborted ? Promise.reject(new ClientClosedError()) : fn(ctl.signal));
    const promise = after ? after.then(go, go) : go();
    promise.catch(() => {}); // every caller observes it through attach(); this only keeps an abandoned (aborted) run from being an unhandled rejection
    return { promise, ctl, refs: 0 };
  }

  private watch(key: string, shared: Shared<T>) {
    const done = () => {
      const slot = this.slots.get(key);
      if (!slot || slot.running !== shared) return;
      if (slot.queued) { slot.running = slot.queued; slot.queued = null; this.watch(key, slot.running); }
      else this.slots.delete(key);
    };
    shared.promise.then(done, done);
  }

  private attach(shared: Shared<T>, signal?: AbortSignal): Promise<T> {
    shared.refs++;
    if (!signal) return shared.promise;
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => { if (--shared.refs === 0) shared.ctl.abort(); reject(new ClientClosedError()); };
      signal.addEventListener("abort", onAbort, { once: true });
      shared.promise.then(
        (v) => { signal.removeEventListener("abort", onAbort); resolve(v); },
        (e) => { signal.removeEventListener("abort", onAbort); reject(e); },
      );
    });
  }
}
