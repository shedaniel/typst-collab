import { mkdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Hono } from "hono";
import type { AppConfig } from "../context";
import { NotFoundError, UpstreamError, ValidationError } from "./errors";
import { log } from "./log";

const UPSTREAM = "https://packages.typst.org/preview";
const FILE_RE = /^[a-z0-9][a-z0-9_-]{0,63}-\d{1,6}\.\d{1,6}\.\d{1,6}\.tar\.gz$/;
const MAX_PACKAGE_BYTES = 200 * 1024 * 1024;
const INDEX_TTL_MS = 3_600_000;

/** Caching proxy for the Typst package registry (package versions are immutable; the index is cached for an hour). */
export function mountPackages(app: Hono, config: Pick<AppConfig, "packageCacheDir">, fetchImpl: typeof fetch = fetch, upstream = UPSTREAM) {
  const dir = join(config.packageCacheDir, "preview");
  const inflight = new Map<string, Promise<void>>();

  async function download(url: string, dest: string, maxBytes: number) {
    let res: Response;
    try {
      res = await fetchImpl(url, { signal: AbortSignal.timeout(60_000) });
    } catch (e) {
      throw new UpstreamError(`Could not reach the package registry: ${(e as Error).message}`);
    }
    if (res.status === 404) throw new NotFoundError("Package not found");
    if (!res.ok || !res.body) throw new UpstreamError(`Package registry answered HTTP ${res.status}`);
    if (Number(res.headers.get("content-length")) > maxBytes) throw new UpstreamError("Package is too large");
    await mkdir(dir, { recursive: true });
    const tmp = `${dest}.${crypto.randomUUID()}.tmp`;
    try {
      const out = Bun.file(tmp).writer();
      let n = 0;
      try {
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
          if ((n += chunk.byteLength) > maxBytes) throw new UpstreamError("Package is too large");
          out.write(chunk);
        }
      } finally {
        await out.end();
      }
      await rename(tmp, dest);
    } catch (e) {
      await rm(tmp, { force: true }).catch(() => {});
      if (e instanceof UpstreamError) throw e;
      throw new UpstreamError(`Download failed: ${(e as Error).message}`);
    }
  }

  const once = (key: string, fn: () => Promise<void>) => {
    let p = inflight.get(key);
    if (!p) { p = fn().finally(() => inflight.delete(key)); inflight.set(key, p); }
    return p;
  };

  app.get("/api/packages/index.json", async () => {
    const path = join(dir, "index.json");
    const age = await stat(path).then((s) => Date.now() - s.mtimeMs, () => Infinity);
    if (age > INDEX_TTL_MS) {
      try {
        await once("index", () => download(`${upstream}/index.json`, path, 64 * 1024 * 1024));
      } catch (e) {
        if (age === Infinity) throw e;
        log.warn("package index refresh failed; serving stale copy", { error: e });
      }
    }
    return new Response(Bun.file(path), { headers: { "content-type": "application/json", "cache-control": "public, max-age=300" } });
  });

  app.get("/api/packages/preview/:file", async (c) => {
    const file = c.req.param("file");
    if (!FILE_RE.test(file)) throw new ValidationError("Invalid package file name (expected <name>-<x.y.z>.tar.gz)");
    const path = join(dir, file);
    if (!(await Bun.file(path).exists())) await once(file, () => download(`${upstream}/${file}`, path, MAX_PACKAGE_BYTES));
    return new Response(Bun.file(path), { headers: { "content-type": "application/gzip", "cache-control": "public, max-age=31536000, immutable" } });
  });
}
