import { stat } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import type { Hono } from "hono";

const COMPRESSIBLE = /\.(?:js|mjs|css|html|json|svg|wasm|txt|map|xml|webmanifest|ttf|otf)$/i;
const API_PREFIX = /^\/(?:api|ws|mcp)(?:\/|$)/;

/** Serve the built SPA with sensible caching, gzip for compressible files and index.html history fallback. */
export function mountSpa(app: Hono, distDir: string) {
  const root = resolve(distDir);
  const gz = new Map<string, { key: string; data: Uint8Array<ArrayBuffer> }>();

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

    const isIndex = file === join(root, "index.html");
    const etag = `W/"${info.size.toString(36)}-${Math.floor(info.mtimeMs).toString(36)}"`;
    const headers = new Headers({
      etag,
      "cache-control": isIndex ? "no-cache" : /\/assets\//.test(file) ? "public, max-age=31536000, immutable" : "public, max-age=3600",
      vary: "Accept-Encoding",
    });
    if (c.req.header("if-none-match") === etag) return new Response(null, { status: 304, headers });

    const bunFile = Bun.file(file);
    headers.set("content-type", bunFile.type || "application/octet-stream");
    if (COMPRESSIBLE.test(file) && info.size > 512 && /\bgzip\b/.test(c.req.header("accept-encoding") ?? "")) {
      let hit = gz.get(file);
      if (hit?.key !== etag) {
        hit = { key: etag, data: Bun.gzipSync(new Uint8Array(await bunFile.arrayBuffer())) as Uint8Array<ArrayBuffer> };
        gz.set(file, hit);
      }
      headers.set("content-encoding", "gzip");
      return new Response(hit.data, { headers });
    }
    return new Response(bunFile, { headers });
  });
}

function decodeURIComponentSafe(s: string) {
  try { return decodeURIComponent(s); } catch { return s; }
}
