import { existsSync } from "node:fs";
import { resolve, join } from "node:path";
import type { AppConfig } from "../context";
import { loadAiDetectConfig } from "../aidetect/config";
import { loadAuthConfig } from "../auth/config";
import { loadRuntimeConfig } from "./runtime-config";

/** Where the image installs the font pack, and where scripts/fetch-fonts.sh puts it for local development. */
export const IMAGE_FONT_DIR = "/usr/share/fonts/typst-collab";
const DEV_FONT_DIR = resolve(import.meta.dir, "../../../../.tools/fonts");

/** FONT_DIR (empty string disables the pack); otherwise the image location, otherwise `<repo>/.tools/fonts`, if they exist. */
function resolveFontDir(env: string | undefined): string | null {
  if (env !== undefined) return env === "" ? null : resolve(env);
  return [IMAGE_FONT_DIR, DEV_FONT_DIR].find((d) => existsSync(d)) ?? null;
}

const bool = (v: string | undefined, d: boolean) => (v === undefined || v === "" ? d : /^(1|true|yes|on)$/i.test(v));

export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const dataDir = resolve(env.DATA_DIR || "./data");
  const port = Number(env.PORT || 3000);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`Invalid PORT: ${env.PORT}`);
  return {
    port,
    dataDir,
    publicUrl: env.PUBLIC_URL ? env.PUBLIC_URL.replace(/\/+$/, "") : null,
    s3: {
      endpoint: env.S3_ENDPOINT || "http://localhost:9000",
      region: env.S3_REGION || "us-east-1",
      bucket: env.S3_BUCKET || "typst-collab",
      accessKeyId: env.S3_ACCESS_KEY_ID || env.MINIO_ROOT_USER || "minioadmin",
      secretAccessKey: env.S3_SECRET_ACCESS_KEY || env.MINIO_ROOT_PASSWORD || "minioadmin",
      forcePathStyle: bool(env.S3_FORCE_PATH_STYLE, true),
    },
    typstBin: env.TYPST_BIN || "typst",
    tinymistBin: env.TINYMIST_BIN || "tinymist",
    packageCacheDir: resolve(env.PACKAGE_CACHE_DIR || join(dataDir, "packages")),
    webDistDir: env.WEB_DIST_DIR ? resolve(env.WEB_DIST_DIR) : null,
    fontDir: resolveFontDir(env.FONT_DIR),
    runtime: loadRuntimeConfig(env),
    auth: loadAuthConfig(env),
    aiDetect: loadAiDetectConfig(env),
  };
}
