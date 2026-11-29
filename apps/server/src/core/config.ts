import { resolve, join } from "node:path";
import type { AppConfig } from "../context";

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
  };
}
