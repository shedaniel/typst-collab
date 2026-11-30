#!/usr/bin/env bun
/**
 * Build-time brotli: writes `<file>.br` (quality 11, 16 MiB window) next to every compressible file of the web build, so the server
 * serves them with zero runtime compression (no startup CPU burn / RSS spike, no first-request gzip fallback for the 28 MB wasm).
 * usage: bun scripts/precompress-dist.ts apps/web/dist
 */
import { readdirSync, statSync, writeFileSync, rmSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join, resolve } from "node:path";
import { brotliCompress, constants as zc } from "node:zlib";
import { promisify } from "node:util";

const brotli = promisify(brotliCompress);
const COMPRESSIBLE = /\.(?:js|mjs|css|html|json|svg|wasm|txt|xml|webmanifest|ttf|otf|ttc|dic|aff)$/i;
const root = resolve(process.argv[2] ?? "apps/web/dist");
const files = (readdirSync(root, { recursive: true }) as string[]).filter((n) => COMPRESSIBLE.test(n)).map((n) => join(root, n)).filter((p) => statSync(p).size > 512);
let i = 0, saved = 0, total = 0;
const t0 = Date.now();
await Promise.all(Array.from({ length: Math.max(1, availableParallelism() - 1) }, async () => {
  for (let f = files[i++]; f; f = files[i++]) {
    const raw = await Bun.file(f).bytes();
    const out = await brotli(raw, { params: { [zc.BROTLI_PARAM_QUALITY]: 11, [zc.BROTLI_PARAM_LGWIN]: 24, [zc.BROTLI_PARAM_SIZE_HINT]: raw.byteLength } });
    total += raw.byteLength;
    if (out.byteLength < raw.byteLength * 0.95) { writeFileSync(`${f}.br`, out); saved += raw.byteLength - out.byteLength; } else rmSync(`${f}.br`, { force: true });
  }
}));
console.log(`precompressed ${files.length} files: ${(total / 1048576).toFixed(1)} MB -> saved ${(saved / 1048576).toFixed(1)} MB in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
