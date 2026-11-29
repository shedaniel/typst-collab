import { mkdirSync, openSync, closeSync, readSync, rmSync, readdirSync, statSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { ByteSource } from "./multipart";

/**
 * A request body streamed to a temp file instead of memory (ZIP imports: a 200 MB archive used to cost 850 MB-1.4 GB of RSS, because the body,
 * a parsed copy and every inflated entry were alive together). The file lives in `<DATA_DIR>/tmp`, never in a tmpfs; leftovers of a crashed
 * process are removed at startup.
 */
export interface Spool extends ByteSource {
  path: string;
  /** Delete the file (and close the read handle). */
  remove(): void;
}

export const spoolDir = (dataDir: string) => join(dataDir, "tmp");

export function sweepSpool(dataDir: string) {
  try {
    for (const f of readdirSync(spoolDir(dataDir))) if (f.startsWith("upload-") && Date.now() - statSync(join(spoolDir(dataDir), f)).mtimeMs > 60_000) rmSync(join(spoolDir(dataDir), f), { force: true });
  } catch { /* no spool dir yet */ }
}

export async function spoolBody(req: Request, max: number, tooLarge: () => Error, dataDir: string): Promise<Spool> {
  const declared = Number(req.headers.get("content-length"));
  if (declared > max) throw tooLarge();
  mkdirSync(spoolDir(dataDir), { recursive: true });
  const path = join(spoolDir(dataDir), `upload-${crypto.randomUUID()}`);
  let fd: number | null = null;
  const remove = () => { if (fd !== null) { try { closeSync(fd); } catch { /* closed */ } fd = null; } rmSync(path, { force: true }); };
  const wfd = openSync(path, "w", 0o600);
  let n = 0;
  try {
    if (req.body) {
      for await (const chunk of req.body as unknown as AsyncIterable<Uint8Array>) {
        n += chunk.byteLength;
        if (n > max) throw tooLarge(); // the real count again (a lying Content-Length buys nothing)
        // synchronous: a page-cache write of a few MiB takes about a millisecond, and draining the socket fast matters more than that
        // (the runtime queues whatever we have not consumed yet in memory)
        for (let o = 0; o < chunk.byteLength;) o += writeSync(wfd, chunk, o, chunk.byteLength - o);
      }
    }
  } catch (e) {
    try { closeSync(wfd); } catch { /* closed */ }
    rmSync(path, { force: true });
    throw e;
  }
  closeSync(wfd);
  const scratch = Buffer.allocUnsafe(4 * 1024 * 1024);
  return {
    path,
    size: n,
    volatile: true,
    remove,
    // synchronous positional reads of a few MiB from the page cache; the inflater that consumes them is synchronous too
    read(offset, length) {
      fd ??= openSync(path, "r");
      const want = Math.min(length, n - offset, scratch.length);
      if (want <= 0) return new Uint8Array(0);
      let got = 0;
      while (got < want) { const r = readSync(fd, scratch, got, want - got, offset + got); if (r === 0) break; got += r; }
      return scratch.subarray(0, got);
    },
  };
}
