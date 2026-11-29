/** LSP base protocol framing: `Content-Length: N\r\n[other headers]\r\n\r\n<N bytes of UTF-8 JSON>`. */

const SEPARATOR = Buffer.from("\r\n\r\n");

export class FrameError extends Error {}

export function encodeFrame(json: string): Buffer {
  const body = Buffer.from(json, "utf8");
  return Buffer.concat([Buffer.from(`Content-Length: ${body.byteLength}\r\n\r\n`, "ascii"), body]);
}

/** Incremental decoder: feed arbitrary stdout chunks, get complete message bodies back. */
export class FrameDecoder {
  private buffer: Buffer = Buffer.alloc(0);
  /** Body length of the frame whose header was already parsed. */
  private expected: number | null = null;

  constructor(private readonly maxBytes: number) {}

  push(chunk: Buffer): string[] {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    const out: string[] = [];
    for (;;) {
      if (this.expected === null) {
        const end = this.buffer.indexOf(SEPARATOR);
        if (end === -1) {
          if (this.buffer.length > 8192) throw new FrameError("LSP header too large");
          break;
        }
        this.expected = parseContentLength(this.buffer.subarray(0, end).toString("ascii"), this.maxBytes);
        this.buffer = this.buffer.subarray(end + SEPARATOR.length);
      }
      if (this.buffer.length < this.expected) break;
      out.push(this.buffer.subarray(0, this.expected).toString("utf8"));
      this.buffer = this.buffer.subarray(this.expected);
      this.expected = null;
    }
    return out;
  }
}

function parseContentLength(header: string, maxBytes: number): number {
  for (const line of header.split("\r\n")) {
    const m = /^content-length\s*:\s*(\d+)\s*$/i.exec(line);
    if (m) {
      const n = Number(m[1]);
      if (n > maxBytes) throw new FrameError(`LSP message of ${n} bytes exceeds the ${maxBytes} byte limit`);
      return n;
    }
  }
  throw new FrameError("LSP header without Content-Length");
}
