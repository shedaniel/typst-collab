import { readdirSync, readFileSync, statSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import type { Hono } from "hono";
import { log } from "./log";
import { Compressor, sendFile } from "./send-file";

const COMPRESSIBLE = /\.(?:js|mjs|css|html|json|svg|wasm|txt|map|xml|webmanifest|ttf|otf|ttc|dic|aff)$/i;
const API_PREFIX = /^\/(?:api|ws|mcp)(?:\/|$)/;

/** Explicit types where the runtime's table is missing or wrong (wasm must be application/wasm for streaming compile). */
const MIME: Record<string, string> = {
  wasm: "application/wasm",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json; charset=utf-8",
  webmanifest: "application/manifest+json",
  svg: "image/svg+xml",
  ttf: "font/ttf",
  otf: "font/otf",
  ttc: "font/collection",
  woff2: "font/woff2",
  dic: "application/octet-stream", // hunspell dictionaries: encoding is declared inside the .aff, never assume UTF-8
  aff: "application/octet-stream",
};

export const weakEtag = (size: number, mtimeMs: number) => `W/"${size.toString(36)}-${Math.floor(mtimeMs).toString(36)}"`;

export function cacheControl(path: string, isIndex: boolean): string {
  if (isIndex) return "no-cache";
  if (/\/assets\//.test(path)) return "public, max-age=31536000, immutable"; // content-hashed by the bundler
  if (/\/typst-fonts\//.test(path)) return "public, max-age=604800"; // stable file names: a week, then revalidate by ETag
  return "public, max-age=3600";
}

export interface SpaOptions {
  /** Precompress dist files with brotli in the background at startup (default true). */
  precompress?: boolean;
  /** Extra response headers for a served file (e.g. a Content-Security-Policy for worker scripts). */
  headersFor?: (file: string) => Record<string, string> | undefined;
}

/** Serve the built SPA: ETag/304, Range, br/gzip (cached in memory), long-lived caching and index.html history fallback. */
export function mountSpa(app: Hono, distDir: string, opts: SpaOptions = {}) {
  const root = resolve(distDir);
  const compressor = new Compressor();
  // `<file>.br` written at image build time (scripts/precompress-dist.ts), found once at startup (dist is immutable per deploy).
  const sidecars = new Map<string, { path: string; size: number; data?: Uint8Array }>();
  try {
    for (const name of readdirSync(root, { recursive: true }) as string[]) {
      if (!name.endsWith(".br")) continue;
      const br = join(root, name), orig = br.slice(0, -3);
      const b = statSync(br), o = statSync(orig, { throwIfNoEntry: false });
      if (o?.isFile() && b.mtimeMs >= o.mtimeMs - 1000) sidecars.set(orig, { path: br, size: b.size, data: b.size <= 256 * 1024 ? new Uint8Array(readFileSync(br)) : undefined });
    }
  } catch { /* no dist yet */ }

  if (opts.precompress !== false) {
    void (async () => {
      const files: { path: string; etag: string; size: number }[] = [];
      for (const name of await readdir(root, { recursive: true })) {
        if (!COMPRESSIBLE.test(name) || name.endsWith(".map")) continue;
        const path = join(root, name);
        const info = await stat(path).catch(() => null);
        if (info?.isFile() && info.size > 512 && !sidecars.has(path)) files.push({ path, etag: weakEtag(info.size, info.mtimeMs), size: info.size });
      }
      if (sidecars.size) log.info("static assets: serving prebuilt brotli (.br) files from the web build", { sidecars: sidecars.size, compressedAtRuntime: files.length });
      if (files.length) await compressor.warm(files, async (p) => new Uint8Array(await Bun.file(p).arrayBuffer()));
    })().catch((e) => log.warn("static precompression aborted", { error: e }));
  }

  app.on(["GET", "HEAD"], "*", async (c) => {
    const pathname = decodeURIComponentSafe(new URL(c.req.url).pathname);
    if (API_PREFIX.test(pathname)) return c.json({ error: { code: "not_found", message: `No route for ${c.req.method} ${pathname}` } }, 404);

    let file = resolve(join(root, pathname));
    let info = file === root || file.startsWith(root + sep) ? await stat(file).catch(() => null) : null;
    if (info?.isDirectory()) { file = join(file, "index.html"); info = await stat(file).catch(() => null); }
    if (!info?.isFile()) {
      if (/\.[a-z0-9]{1,8}$/i.test(pathname)) return c.json({ error: { code: "not_found", message: "Not found" } }, 404);
      file = join(root, "index.html"); // client-side routes
      info = await stat(file).catch(() => null);
      if (!info) return c.json({ error: { code: "not_found", message: "Web app is not built" } }, 404);
    }

    const ext = file.slice(file.lastIndexOf(".") + 1).toLowerCase();
    const headers = new Headers({
      "content-type": MIME[ext] ?? Bun.file(file).type ?? "application/octet-stream",
      "cache-control": cacheControl(file, file === join(root, "index.html")),
      ...opts.headersFor?.(file),
    });
    return sendFile({ req: c.req.raw, path: file, size: info.size, etag: weakEtag(info.size, info.mtimeMs), headers, compressor: COMPRESSIBLE.test(file) ? compressor : null, sidecar: sidecars.get(file) ?? null });
  });
}

function decodeURIComponentSafe(s: string) {
  try { return decodeURIComponent(s); } catch { return s; }
}
