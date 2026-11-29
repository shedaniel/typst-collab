import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

export class FetchError extends Error {}

const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 20_000;

const v4 = (ip: string) => ip.split(".").map(Number) as [number, number, number, number];

/** Always blocked: unspecified, loopback, link-local (cloud metadata), multicast/reserved. */
function ipv4Blocked(ip: string): boolean {
  const [a = 0, b = 0] = v4(ip);
  return a === 0 || a === 127 || (a === 169 && b === 254) || a >= 224;
}
/** LAN-ish ranges: RFC 1918, CGNAT / Tailscale (100.64/10), benchmarking (198.18/15). Blocked unless ALLOW_PRIVATE_FETCH. */
function ipv4Private(ip: string): boolean {
  const [a = 0, b = 0] = v4(ip);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19));
}

/** `::ffff:a.b.c.d` and `::ffff:7f00:1` -> dotted quad. */
function mappedV4(v6: string): string | null {
  const dotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v6);
  if (dotted) return dotted[1]!;
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(v6);
  if (!hex) return null;
  const hi = parseInt(hex[1]!, 16), lo = parseInt(hex[2]!, 16);
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
}

/** Is `ip` a destination the MCP URL fetch must refuse? (always: loopback, link-local/metadata, multicast; unless `allowPrivate`: LAN ranges) */
export function ipBlocked(ip: string, allowPrivate: boolean): boolean {
  if (isIP(ip) === 4) return ipv4Blocked(ip) || (!allowPrivate && ipv4Private(ip));
  const v6 = ip.toLowerCase();
  if (v6 === "::" || v6 === "::1" || /^fe[89ab]/.test(v6) || v6.startsWith("ff")) return true; // unspecified, loopback, fe80::/10, multicast
  const mapped = mappedV4(v6);
  if (mapped) return ipv4Blocked(mapped) || (!allowPrivate && ipv4Private(mapped));
  return !allowPrivate && /^f[cd]/.test(v6); // unique local fc00::/7
}

/** Reject non-http(s) schemes and hosts that resolve to loopback/link-local/metadata (and, unless allowed, private) addresses. */
async function assertAllowed(url: URL, allowPrivate: boolean): Promise<void> {
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new FetchError(`Only http(s) URLs are supported (got ${url.protocol})`);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => { throw new FetchError(`Cannot resolve host "${host}"`); })).map((a) => a.address);
  if (addresses.some((a) => ipBlocked(a, allowPrivate))) {
    throw new FetchError(`Refusing to fetch from ${host}: loopback, link-local${allowPrivate ? "" : ", private-network"} and metadata addresses are blocked`);
  }
}

export interface Downloaded {
  data: Uint8Array;
  contentType: string | null;
}

/**
 * GET an http(s) URL with a size cap, a timeout, and redirect re-validation. Meant for agents that want to pull an
 * image into a project; it blocks the obvious SSRF targets (loopback, link-local/metadata) but is not a hardened proxy.
 */
export async function downloadUrl(raw: string, maxBytes: number, opts: { allowPrivate?: boolean } = {}): Promise<Downloaded> {
  const allowPrivate = opts.allowPrivate ?? true; // legacy default (AUTH_MODE=none); the MCP tool passes ALLOW_PRIVATE_FETCH
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new FetchError(`Invalid URL: ${raw}`);
  }
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  for (let hop = 0; ; hop++) {
    await assertAllowed(url, allowPrivate);
    let res: Response;
    try {
      res = await fetch(url, { redirect: "manual", signal, headers: { "User-Agent": "typst-collab", Accept: "*/*" } });
    } catch (e) {
      throw new FetchError(`Download failed: ${signal.aborted ? `timed out after ${TIMEOUT_MS / 1000}s` : (e as Error).message}`);
    }
    if (res.status >= 300 && res.status < 400 && res.headers.has("location")) {
      if (hop >= MAX_REDIRECTS) throw new FetchError("Too many redirects");
      url = new URL(res.headers.get("location")!, url);
      await res.body?.cancel();
      continue;
    }
    if (!res.ok) throw new FetchError(`Download failed: HTTP ${res.status} ${res.statusText}`);
    const declared = Number(res.headers.get("content-length"));
    if (declared > maxBytes) throw new FetchError(`File is ${declared} bytes; the limit is ${maxBytes}`);
    return { data: await readCapped(res, maxBytes, signal), contentType: res.headers.get("content-type")?.split(";")[0]?.trim() || null };
  }
}

async function readCapped(res: Response, maxBytes: number, signal: AbortSignal): Promise<Uint8Array> {
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new FetchError(`File exceeds the ${maxBytes} byte limit`);
      }
      chunks.push(value);
    }
  } catch (e) {
    if (e instanceof FetchError) throw e;
    throw new FetchError(`Download failed: ${signal.aborted ? `timed out after ${TIMEOUT_MS / 1000}s` : (e as Error).message}`);
  }
  return Buffer.concat(chunks);
}
