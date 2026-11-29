import { brotliCompress, constants as zc, gzip } from "node:zlib";
import { promisify } from "node:util";
import { parseRange } from "./rest";
import { log } from "./log";

const brotli = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

export type Encoding = "br" | "gzip";

/** Content-Encoding to use for an `Accept-Encoding` header (br preferred, `q=0` respected); null = identity. */
export function negotiate(header: string | null | undefined): Encoding | null {
  if (!header) return null;
  const q: Record<string, number> = {};
  for (const part of header.split(",")) {
    const [name, ...params] = part.trim().toLowerCase().split(";");
    const qv = params.map((p) => /^\s*q=([\d.]+)\s*$/.exec(p)?.[1]).find((v) => v !== undefined);
    if (name) q[name] = qv === undefined ? 1 : Number(qv);
  }
  const ok = (e: string) => (q[e] ?? q["*"] ?? 0) > 0;
  return ok("br") ? "br" : ok("gzip") ? "gzip" : null;
}

const BR_FAST = 9;   // on demand / first pass: ~6 s for a 28 MB wasm
const BR_BEST = 11;  // background upgrade: ~1 min for the same wasm, another ~12% smaller
const SMALL = 256 * 1024; // files up to this size are compressed on the request path (milliseconds)

interface Entry { etag: string; data: Buffer; quality: number }

/**
 * In-memory cache of compressed file variants, keyed by path + ETag. Compression always runs on the libuv threadpool
 * (never on the event loop); large files fall back to gzip / identity until brotli is ready.
 */
export class Compressor {
  private cache = new Map<string, Entry>();
  private jobs = new Map<string, Promise<Buffer>>();

  peek(enc: Encoding, path: string, etag: string): Buffer | null {
    const e = this.cache.get(`${enc}:${path}`);
    return e?.etag === etag ? e.data : null;
  }

  /** Compress (deduplicated). `quality` only applies to brotli; an existing entry of equal/better quality is reused. */
  compress(enc: Encoding, path: string, etag: string, read: () => Promise<Uint8Array>, quality = BR_FAST): Promise<Buffer> {
    const key = `${enc}:${path}`;
    const have = this.cache.get(key);
    if (have?.etag === etag && (enc === "gzip" || have.quality >= quality)) return Promise.resolve(have.data);
    const job = `${key}:${etag}:${quality}`;
    let p = this.jobs.get(job);
    if (!p) {
      p = (async () => {
        const raw = await read();
        const data = enc === "gzip"
          ? await gzipAsync(raw, { level: 6 })
          : await brotli(raw, { params: { [zc.BROTLI_PARAM_QUALITY]: quality, [zc.BROTLI_PARAM_SIZE_HINT]: raw.byteLength, [zc.BROTLI_PARAM_LGWIN]: 24 } });
        const cur = this.cache.get(key);
        if (!cur || cur.etag !== etag || cur.quality <= quality) this.cache.set(key, { etag, data, quality });
        return data;
      })().finally(() => this.jobs.delete(job));
      this.jobs.set(job, p);
    }
    return p;
  }

  /** Background precompression: fast brotli for everything first, then the best quality, one file at a time. */
  async warm(files: { path: string; etag: string; size: number }[], read: (path: string) => Promise<Uint8Array>) {
    const run = async (quality: number, concurrency: number) => {
      let i = 0;
      await Promise.all(Array.from({ length: concurrency }, async () => {
        for (let f = files[i++]; f; f = files[i++]) {
          try { await this.compress("br", f.path, f.etag, () => read(f.path), quality); }
          catch (e) { log.warn("precompress failed", { file: f.path, error: e }); }
        }
      }));
    };
    const t0 = performance.now();
    await run(BR_FAST, 2);
    files = [...files].sort((a, b) => a.size - b.size); // small files first: they benefit the most per CPU second
    await run(BR_BEST, 1);
    log.info("static assets precompressed", { files: files.length, ms: Math.round(performance.now() - t0) });
  }

  /** Bytes + encoding to serve now, or null for identity. Never blocks the event loop; big files may fall back to gzip. */
  async variant(enc: Encoding | null, path: string, etag: string, size: number, read: () => Promise<Uint8Array>): Promise<{ data: Buffer; encoding: Encoding } | null> {
    if (!enc) return null;
    if (enc === "br") {
      const hit = this.peek("br", path, etag);
      if (hit) return { data: hit, encoding: "br" };
      const job = this.compress("br", path, etag, read).catch(() => null); // keep going in the background
      if (size <= SMALL) { const d = await job; if (d) return { data: d, encoding: "br" }; }
    }
    const g = this.peek("gzip", path, etag) ?? (await this.compress("gzip", path, etag, read).catch(() => null));
    return g ? { data: g, encoding: "gzip" } : null;
  }
}

const strip = (t: string) => t.trim().replace(/^W\//, "");
/** `If-None-Match` using weak comparison. */
export function etagMatches(header: string | null | undefined, etag: string): boolean {
  if (!header) return false;
  return header.trim() === "*" || header.split(",").some((t) => strip(t) === strip(etag));
}

export interface SendFileOptions {
  req: Request;
  path: string;
  size: number;
  /** Weak ETag; headers such as Cache-Control / Content-Type are expected in `headers`. */
  etag: string;
  headers: Headers;
  /** null = never compress (already-compressed formats). */
  compressor: Compressor | null;
}

/**
 * Conditional (304), Range (always identity, 206/416) and negotiated br/gzip delivery of one file.
 * Always sets ETag, Vary: Accept-Encoding, Accept-Ranges and an exact Content-Length.
 */
export async function sendFile(o: SendFileOptions): Promise<Response> {
  const { req, headers } = o;
  const head = req.method === "HEAD";
  headers.set("etag", o.etag);
  headers.set("vary", "Accept-Encoding");
  headers.set("accept-ranges", "bytes");
  if (etagMatches(req.headers.get("if-none-match"), o.etag)) return new Response(null, { status: 304, headers });

  const file = Bun.file(o.path);
  const range = parseRange(req.headers.get("range") ?? undefined, o.size);
  if (range === "unsat") {
    headers.set("content-range", `bytes */${o.size}`);
    return new Response(null, { status: 416, headers });
  }
  if (range) {
    headers.set("content-range", `bytes ${range.start}-${range.end}/${o.size}`);
    headers.set("content-length", String(range.end - range.start + 1));
    // (materialized: a lazily-sliced Bun file can lose its slice when the response is re-wrapped)
    return new Response(head ? null : new Uint8Array(await file.slice(range.start, range.end + 1).arrayBuffer()), { status: 206, headers });
  }

  const v = o.compressor && o.size > 512 ? await o.compressor.variant(negotiate(req.headers.get("accept-encoding")), o.path, o.etag, o.size, async () => new Uint8Array(await file.arrayBuffer())) : null;
  if (v) {
    headers.set("content-encoding", v.encoding);
    headers.set("content-length", String(v.data.byteLength));
    return new Response(head ? null : new Uint8Array(v.data.buffer, v.data.byteOffset, v.data.byteLength), { headers });
  }
  headers.set("content-length", String(o.size));
  return new Response(head ? null : file, { headers });
}
