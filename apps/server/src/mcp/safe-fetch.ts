import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

export class FetchError extends Error {}

const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 20_000;

function ipv4Blocked(ip: string): boolean {
  const [a = 0, b = 0] = ip.split(".").map(Number);
  return a === 0 || a === 127 || (a === 169 && b === 254) || a >= 224; // unspecified, loopback, link-local (cloud metadata), multicast/reserved
}

function ipBlocked(ip: string): boolean {
  if (isIP(ip) === 4) return ipv4Blocked(ip);
  const v6 = ip.toLowerCase();
  if (v6 === "::" || v6 === "::1" || v6.startsWith("fe80:") || v6.startsWith("ff")) return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v6);
  return mapped ? ipv4Blocked(mapped[1]!) : false;
}

/** Reject non-http(s) schemes and hosts that resolve to loopback/link-local/metadata addresses. */
async function assertAllowed(url: URL): Promise<void> {
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new FetchError(`Only http(s) URLs are supported (got ${url.protocol})`);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => { throw new FetchError(`Cannot resolve host "${host}"`); })).map((a) => a.address);
  if (addresses.some(ipBlocked)) throw new FetchError(`Refusing to fetch from ${host}: loopback, link-local and metadata addresses are blocked`);
}

export interface Downloaded {
  data: Uint8Array;
  contentType: string | null;
}

/**
 * GET an http(s) URL with a size cap, a timeout, and redirect re-validation. Meant for agents that want to pull an
 * image into a project; it blocks the obvious SSRF targets (loopback, link-local/metadata) but is not a hardened proxy.
 */
export async function downloadUrl(raw: string, maxBytes: number): Promise<Downloaded> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new FetchError(`Invalid URL: ${raw}`);
  }
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  for (let hop = 0; ; hop++) {
    await assertAllowed(url);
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
