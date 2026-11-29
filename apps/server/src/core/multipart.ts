/**
 * Minimal multipart/form-data reader that works on offsets, not copies. `Request.formData()` copies a large upload twice (body -> File ->
 * ArrayBuffer): for a 200 MB ZIP that is 600 MB for one request. Here a part is just a byte range of the source (a buffer or a spooled file).
 * Returns null for anything unusual (no boundary, RFC 5987 names, non-binary transfer encodings, missing terminator ...): callers then fall back
 * to the runtime's parser, so behaviour never gets stricter.
 */
export interface ByteSource {
  size: number;
  /** Up to `length` bytes at `offset` (fewer at the end). May return a view into shared memory: callers must not keep it. */
  read(offset: number, length: number): Uint8Array;
  /** `read` returns a view of a scratch buffer that the next `read` overwrites: copy before keeping it. */
  volatile?: boolean;
}

export const memorySource = (data: Uint8Array): ByteSource => ({ size: data.byteLength, read: (o, l) => data.subarray(o, Math.min(data.byteLength, o + l)) });

/** A byte range of another source (e.g. the file part of a spooled multipart body). */
export const sliceSource = (src: ByteSource, start: number, end: number): ByteSource => ({
  size: end - start, volatile: src.volatile, read: (o, l) => (o >= end - start ? new Uint8Array(0) : src.read(start + o, Math.min(l, end - start - o))),
});

export interface MultipartPart {
  name: string;
  filename?: string;
  contentType?: string;
  /** Byte range of the part's content in the source (end exclusive). */
  start: number;
  end: number;
}

const MAX_PARTS = 64;
const SCAN_CHUNK = 1024 * 1024;

/** First offset >= `from` where `needle` occurs, scanning in bounded chunks (no whole-source buffer). -1 if absent. */
function indexOfBytes(src: ByteSource, needle: Buffer, from: number): number {
  let pos = from;
  while (pos < src.size) {
    const chunk = src.read(pos, SCAN_CHUNK + needle.length - 1);
    if (chunk.byteLength < needle.length) return -1;
    const i = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength).indexOf(needle);
    if (i >= 0) return pos + i;
    if (pos + chunk.byteLength >= src.size) return -1;
    pos += SCAN_CHUNK;
  }
  return -1;
}

export function scanMultipart(src: ByteSource, contentType: string): MultipartPart[] | null {
  const m = /boundary=(?:"([^"\r\n]{1,200})"|([^;\s"]{1,200}))/i.exec(contentType);
  const boundary = m?.[1] ?? m?.[2];
  if (!boundary) return null;
  const delim = Buffer.from(`--${boundary}`);
  const next = Buffer.from(`\r\n--${boundary}`);
  const parts: MultipartPart[] = [];
  let pos = indexOfBytes(src, delim, 0);
  if (pos < 0) return null;
  for (;;) {
    pos += delim.length;
    const tail = src.read(pos, 2);
    if (tail[0] === 0x2d && tail[1] === 0x2d) return parts.length ? parts : null; // closing delimiter
    if (tail[0] !== 0x0d || tail[1] !== 0x0a) return null;
    pos += 2;
    const headBytes = src.read(pos, 8192 + 4);
    const headEnd = Buffer.from(headBytes.buffer, headBytes.byteOffset, headBytes.byteLength).indexOf("\r\n\r\n");
    if (headEnd < 0) return null;
    const head = Buffer.from(headBytes.buffer, headBytes.byteOffset, headEnd).toString("utf8");
    const start = pos + headEnd + 4;
    const end = indexOfBytes(src, next, start);
    if (end < 0) return null;
    let name: string | undefined, filename: string | undefined, type: string | undefined;
    for (const line of head.split("\r\n")) {
      const colon = line.indexOf(":");
      if (colon < 0) return null;
      const key = line.slice(0, colon).trim().toLowerCase(), value = line.slice(colon + 1).trim();
      if (key === "content-disposition") {
        if (/filename\*\s*=/i.test(value)) return null;
        // (a quote inside a value is percent-encoded by browsers, but not by every client: the value ends at a quote followed by `;` or the end)
        name = /(?:^|;)\s*name="(.*?)"\s*(?:;|$)/i.exec(value)?.[1];
        filename = /(?:^|;)\s*filename="(.*?)"\s*(?:;|$)/i.exec(value)?.[1];
      } else if (key === "content-type") type = value;
      else if (key === "content-transfer-encoding" && value.toLowerCase() !== "binary") return null;
    }
    if (name === undefined) return null;
    parts.push({ name, filename, contentType: type, start, end });
    if (parts.length > MAX_PARTS) return null;
    pos = end + 2; // at the next "--boundary"
  }
}

/** The small text fields of a form (never the file part): name -> value. */
export function formFields(src: ByteSource, parts: MultipartPart[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of parts) if (p.filename === undefined && p.end - p.start <= 4096) out[p.name] = Buffer.from(src.read(p.start, p.end - p.start)).toString("utf8");
  return out;
}
