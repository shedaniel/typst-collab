/** requestIdleCallback with a timer fallback: Safari has neither requestIdleCallback nor cancelIdleCallback. */
export function requestIdle(cb: () => void, timeout = 1000): () => void {
  if (typeof window !== "undefined" && "requestIdleCallback" in window) {
    const id = window.requestIdleCallback(cb, { timeout });
    return () => window.cancelIdleCallback(id);
  }
  const t = setTimeout(cb, Math.min(timeout, 200));
  return () => clearTimeout(t);
}
