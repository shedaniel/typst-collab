import { useCallback, useEffect, useRef, useState } from "react";

export interface AsyncState<T> {
  data: T | undefined;
  error: Error | undefined;
  loading: boolean;
  reload(): void;
  set(next: T | ((prev: T | undefined) => T)): void;
}

/** Tiny data loader: runs `fn` on mount / when deps change, keeps stale data while reloading. */
export function useAsync<T>(fn: () => Promise<T>, deps: readonly unknown[]): AsyncState<T> {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<Error>();
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const seq = useRef(0);

  useEffect(() => {
    const mine = ++seq.current;
    setLoading(true);
    fn().then(
      (v) => { if (seq.current === mine) { setData(v); setError(undefined); setLoading(false); } },
      (e: unknown) => { if (seq.current === mine) { setError(e instanceof Error ? e : new Error(String(e))); setLoading(false); } },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  const set = useCallback((next: T | ((prev: T | undefined) => T)) => {
    setData((prev) => (typeof next === "function" ? (next as (p: T | undefined) => T)(prev) : next));
  }, []);
  return { data, error, loading, reload, set };
}
