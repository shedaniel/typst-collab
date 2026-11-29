import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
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

/** An IPv6 address as eight 16-bit groups (handles `::` and a trailing dotted quad). */
function groups(ip: string): number[] | null {
  let s = ip.toLowerCase().replace(/%.*$/, "");
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (dotted) {
    const [a, b, c, d] = v4(dotted[1]!);
    s = s.slice(0, dotted.index) + ((a! << 8) | b!).toString(16) + ":" + ((c! << 8) | d!).toString(16);
  }
  const parts = s.split("::");
  if (parts.length > 2) return null;
  const head = parts[0] ? parts[0].split(":") : [];
  const tail = parts.length === 2 && parts[1] ? parts[1].split(":") : [];
  const fill = 8 - head.length - tail.length;
  if (parts.length === 1 ? head.length !== 8 : fill < 0) return null;
  const all = [...head, ...(parts.length === 2 ? Array(fill).fill("0") : []), ...tail].map((g) => parseInt(g, 16));
  return all.length === 8 && all.every((n) => Number.isInteger(n) && n >= 0 && n <= 0xffff) ? all : null;
}
const quad = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;

/** Is `ip` a destination the MCP URL fetch must refuse? (always: loopback, link-local/metadata, multicast; unless `allowPrivate`: LAN ranges) */
export function ipBlocked(ip: string, allowPrivate: boolean): boolean {
  if (isIP(ip) === 4) return ipv4Blocked(ip) || (!allowPrivate && ipv4Private(ip));
  const g = groups(ip);
  if (!g) return true; // not an address we understand: refuse
  const zeros = (n: number) => g.slice(0, n).every((x) => x === 0);
  if (zeros(8) || (zeros(7) && g[7] === 1)) return true; // :: and ::1
  // forms that embed an IPv4 address are judged by it: ::ffff:a.b.c.d, ::a.b.c.d, 64:ff9b::a.b.c.d (NAT64), 2002:aabb:ccdd:: (6to4)
  const embedded = (zeros(5) && g[5] === 0xffff) || zeros(6) || (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) ? quad(g[6]!, g[7]!) : g[0] === 0x2002 ? quad(g[1]!, g[2]!) : null;
  if (embedded) return ipv4Blocked(embedded) || (!allowPrivate && ipv4Private(embedded));
  if ((g[0]! & 0xffc0) === 0xfe80 || (g[0]! & 0xff00) === 0xff00) return true; // link-local fe80::/10, multicast ff00::/8
  return !allowPrivate && (g[0]! & 0xfe00) === 0xfc00; // unique local fc00::/7
}

export type Resolver = (host: string) => Promise<{ address: string; family: number }[]>;
const systemResolver: Resolver = async (host) => (await dnsLookup(host, { all: true })).map((a) => ({ address: a.address, family: a.family }));

export interface Downloaded {
  data: Uint8Array;
  contentType: string | null;
}

export interface FetchOptions {
  /** Allow RFC 1918 / CGNAT / ULA destinations (loopback, link-local and metadata stay blocked). Default true (legacy `none` mode). */
  allowPrivate?: boolean;
  /** DNS resolver (tests inject a fake one). */
  resolve?: Resolver;
  timeoutMs?: number;
  maxRedirects?: number;
}

interface Hop { status: number; headers: http.IncomingHttpHeaders; res: http.IncomingMessage }

/** One GET, connecting to exactly `ip` (the address that was validated) while Host, SNI and certificate checks keep using the real hostname. */
function requestPinned(url: URL, pin: { address: string; family: number }, signal: AbortSignal): Promise<Hop> {
  return new Promise((resolve, reject) => {
    const mod = url.protocol === "https:" ? https : http;
    const req = mod.request({
      hostname: url.hostname.replace(/^\[|\]$/g, ""),
      port: url.port || undefined,
      path: `${url.pathname}${url.search}`,
      method: "GET",
      headers: { "user-agent": "typst-collab", accept: "*/*", "accept-encoding": "identity" },
      signal,
      // never re-resolve: the socket goes to the validated address (closes the DNS-rebinding window between check and connect)
      lookup: (_host: string, opts: { all?: boolean }, cb: (err: Error | null, address: unknown, family?: number) => void) => (opts?.all ? cb(null, [{ address: pin.address, family: pin.family }]) : cb(null, pin.address, pin.family)),
    } as http.RequestOptions, (res) => resolve({ status: res.statusCode ?? 0, headers: res.headers, res }));
    req.on("error", reject);
    req.end();
  });
}

/**
 * GET an http(s) URL for an agent that wants to pull a file into a project. DNS is resolved ONCE per hop, every returned address must pass the
 * policy (loopback, link-local/metadata, multicast and, unless allowed, private/CGNAT/ULA ranges, including IPv4 embedded in IPv6), and the
 * connection then goes to that very address with the original Host. Redirects are followed manually (max 3) and every hop is validated
 * again. Size and total time are capped.
 */
export async function downloadUrl(raw: string, maxBytes: number, opts: FetchOptions = {}): Promise<Downloaded> {
  const allowPrivate = opts.allowPrivate ?? true; // legacy default (AUTH_MODE=none); the MCP tool passes ALLOW_PRIVATE_FETCH
  const resolve = opts.resolve ?? systemResolver;
  const timeout = opts.timeoutMs ?? TIMEOUT_MS;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new FetchError(`Invalid URL: ${raw}`);
  }
  const signal = AbortSignal.timeout(timeout);
  for (let hop = 0; ; hop++) {
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new FetchError(`Only http(s) URLs are supported (got ${url.protocol})`);
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await resolve(host).catch(() => { throw new FetchError(`Cannot resolve host "${host}"`); });
    if (!addresses.length) throw new FetchError(`Cannot resolve host "${host}"`);
    if (addresses.some((a) => ipBlocked(a.address, allowPrivate))) {
      throw new FetchError(`Refusing to fetch from ${host}: loopback, link-local${allowPrivate ? "" : ", private-network"} and metadata addresses are blocked`);
    }
    let res: Hop;
    try {
      res = await requestPinned(url, addresses[0]!, signal);
    } catch (e) {
      throw new FetchError(`Download failed: ${signal.aborted ? `timed out after ${timeout / 1000}s` : (e as Error).message}`);
    }
    if (res.status >= 300 && res.status < 400 && res.headers.location) {
      res.res.resume();
      if (hop >= (opts.maxRedirects ?? MAX_REDIRECTS)) throw new FetchError("Too many redirects");
      url = new URL(res.headers.location, url);
      continue;
    }
    if (res.status < 200 || res.status >= 300) { res.res.resume(); throw new FetchError(`Download failed: HTTP ${res.status} ${res.res.statusMessage ?? ""}`.trim()); }
    const declared = Number(res.headers["content-length"]);
    if (declared > maxBytes) { res.res.destroy(); throw new FetchError(`File is ${declared} bytes; the limit is ${maxBytes}`); }
    const type = (Array.isArray(res.headers["content-type"]) ? res.headers["content-type"][0] : res.headers["content-type"])?.split(";")[0]?.trim() || null;
    return { data: await readCapped(res.res, maxBytes, signal, timeout), contentType: type };
  }
}

async function readCapped(res: http.IncomingMessage, maxBytes: number, signal: AbortSignal, timeout: number): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of res) {
      total += (chunk as Buffer).byteLength;
      if (total > maxBytes) { res.destroy(); throw new FetchError(`File exceeds the ${maxBytes} byte limit`); }
      chunks.push(chunk as Buffer);
    }
  } catch (e) {
    if (e instanceof FetchError) throw e;
    throw new FetchError(`Download failed: ${signal.aborted ? `timed out after ${timeout / 1000}s` : (e as Error).message}`);
  }
  return Buffer.concat(chunks);
}
