import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadAiDetectConfig } from "../../aidetect/config";
import { loadAuthConfig } from "../../auth/config";
import type { AppConfig } from "../../context";
import { loadRuntimeConfig } from "../../core/runtime-config";

const repoRoot = resolve(import.meta.dir, "../../../../..");

/** Prefer a repo-local `.tools/<name>`, then an explicit env var, then PATH. */
function findBinary(name: string, envVar: string): string | null {
  const local = join(repoRoot, ".tools", name);
  if (existsSync(local)) return local;
  if (process.env[envVar]) return process.env[envVar]!;
  return Bun.which(name);
}

/** The font pack for tests: FONT_DIR, else `<repo>/.tools/fonts` (scripts/fetch-fonts.sh) when present. */
export const testFontDir = (): string | null => {
  const dir = process.env.FONT_DIR || join(repoRoot, ".tools", "fonts");
  return existsSync(join(dir, "NewCMSans10-Regular.otf")) ? dir : null;
};

export const typstBinary = () => findBinary("typst", "TYPST_BIN");
export const tinymistBinary = () => findBinary("tinymist", "TINYMIST_BIN");

export function testConfig(dataDir: string): AppConfig {
  return {
    port: 0,
    dataDir,
    publicUrl: "http://typst.test",
    s3: { endpoint: "", region: "", bucket: "", accessKeyId: "", secretAccessKey: "", forcePathStyle: true },
    typstBin: typstBinary() ?? "typst",
    tinymistBin: tinymistBinary() ?? "tinymist",
    packageCacheDir: join(dataDir, "packages"),
    webDistDir: null,
    fontDir: testFontDir(),
    runtime: loadRuntimeConfig({}),
    auth: loadAuthConfig({ AUTH_MODE: "none" }),
    aiDetect: loadAiDetectConfig({ AI_DETECT: "off" }),
  };
}
