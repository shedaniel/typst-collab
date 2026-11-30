// Runs ONE user-supplied regular expression over a batch of files, off the main thread: a pattern with catastrophic backtracking can only
// burn this worker, which the caller terminates at its deadline. Messages: in { source, flags, files, limit, maxLine }, out { hits, total }.
const ctx = (globalThis as unknown) as { onmessage: ((e: MessageEvent<any>) => void) | null; postMessage(m: unknown): void };
const splitLines = (text: string): string[] => text.split(/\r\n|\n|\r/);

ctx.onmessage = (e: MessageEvent<{ source: string; flags: string; files: [string, string][]; limit: number; maxLine: number }>) => {
  const { source, flags, files, limit, maxLine } = e.data;
  try {
    const re = new RegExp(source, flags);
    const hits: string[] = [];
    let total = 0;
    for (const [file, text] of files) {
      splitLines(text).forEach((line, i) => {
        if (!re.test(line.length > maxLine ? line.slice(0, maxLine) : line)) return;
        total++;
        if (hits.length < limit) hits.push(`${file}:${i + 1}: ${line.trim().slice(0, 200)}`);
      });
    }
    ctx.postMessage({ ok: true, hits, total });
  } catch (err) {
    ctx.postMessage({ ok: false, error: (err as Error).message });
  }
};
