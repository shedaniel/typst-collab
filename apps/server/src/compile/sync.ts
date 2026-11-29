/** Counting semaphore: at most `limit` tasks run at once, FIFO. */
export class Semaphore {
  private active = 0;
  private waiters: (() => void)[] = [];

  constructor(private readonly limit: number) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) await new Promise<void>((r) => this.waiters.push(r));
    else this.active++;
    try {
      return await fn();
    } finally {
      const next = this.waiters.shift();
      if (next) next(); // hand the slot over directly
      else this.active--;
    }
  }
}

interface Slot<T> {
  running: Promise<T>;
  /** At most one follow-up run, shared by every caller that arrived while `running` was in flight. */
  queued: Promise<T> | null;
}

/**
 * Per-key coalescing for "compute from current state" jobs: callers arriving while a run is in flight cannot
 * reuse it (it may have snapshotted older state), so they all share ONE follow-up run that starts after it ends.
 */
export class Coalescer<T> {
  private slots = new Map<string, Slot<T>>();

  run(key: string, fn: () => Promise<T>): Promise<T> {
    const slot = this.slots.get(key);
    if (!slot) return this.start(key, fn);
    if (!slot.queued) {
      const queued = slot.running.then(
        () => this.promote(key, fn),
        () => this.promote(key, fn),
      );
      slot.queued = queued;
      return queued;
    }
    return slot.queued;
  }

  private promote(key: string, fn: () => Promise<T>): Promise<T> {
    this.slots.delete(key);
    return this.start(key, fn);
  }

  private start(key: string, fn: () => Promise<T>): Promise<T> {
    const running = fn();
    const slot: Slot<T> = { running, queued: null };
    this.slots.set(key, slot);
    const done = () => {
      if (this.slots.get(key) === slot && !slot.queued) this.slots.delete(key);
    };
    running.then(done, done);
    return running;
  }
}
