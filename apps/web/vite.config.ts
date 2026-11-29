import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { execSync } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/** Size of the compiler wasm (decoded), so the download can show "x / y MB" even when a proxy compresses it. */
const compilerWasmBytes = (() => {
  try { return statSync(fileURLToPath(new URL("./node_modules/@myriaddreamin/typst-ts-web-compiler/pkg/typst_ts_web_compiler_bg.wasm", import.meta.url))).size; } catch { return 0; }
})();

/**
 * Identity of this build, shown by /api/health (via dist/build-id.txt) and compared with the one baked into the running
 * page. `BUILD_ID` env wins (Docker build-arg); else the git SHA (plus a timestamp when the tree is dirty); else, with
 * no .git (a Docker context), a timestamp plus a hash of the source file list and sizes.
 */
function computeBuildId(): string {
  if (process.env.BUILD_ID) return process.env.BUILD_ID.trim();
  const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 12);
  try {
    const run = (cmd: string) => execSync(cmd, { stdio: ["ignore", "pipe", "ignore"], cwd: fileURLToPath(new URL(".", import.meta.url)) }).toString().trim();
    const sha = run("git rev-parse --short=10 HEAD");
    if (sha) return run("git status --porcelain").length ? `${sha}-${stamp}` : sha;
  } catch { /* no git here */ }
  const h = createHash("sha1");
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p); else h.update(`${p}:${statSync(p).size};`);
    }
  };
  try { walk(fileURLToPath(new URL("./src", import.meta.url))); } catch { /* keep the timestamp alone */ }
  return `${stamp}-${h.digest("hex").slice(0, 8)}`;
}

/** Where /api, /ws and /mcp go. `VITE_API_TARGET` (or TYPST_COLLAB_BACKEND) points the dev server at another backend, e.g. one running in accounts mode. */
const backend = process.env.VITE_API_TARGET ?? process.env.TYPST_COLLAB_BACKEND ?? "http://localhost:3000";

export default defineConfig(({ command }) => {
  const buildId = command === "build" ? computeBuildId() : "dev";
  return {
  plugins: [
    react(),
    // dist/build-id.txt: the server reports it from /api/health so open tabs can tell they are out of date
    { name: "build-id", apply: "build" as const, generateBundle() { this.emitFile({ type: "asset", fileName: "build-id.txt", source: buildId }); } },
  ],
  define: { __COMPILER_WASM_BYTES__: JSON.stringify(compilerWasmBytes), __BUILD_ID__: JSON.stringify(buildId) },
  resolve: {
    alias: [
      { find: "~", replacement: fileURLToPath(new URL("./src", import.meta.url)) },
      // Hunspell dictionaries ship raw .aff/.dic files; import them as asset URLs (loaded lazily by the spell worker).
      { find: /^@dict\/([a-z-]+)\//, replacement: `${fileURLToPath(new URL("./node_modules", import.meta.url))}/dictionary-$1/` },
    ],
  },
  server: {
    port: 5173,
    proxy: {
      "/api": { target: backend, changeOrigin: false },
      "/ws": { target: backend, ws: true, changeOrigin: false },
      "/mcp": { target: backend, changeOrigin: false },
    },
  },
  worker: { format: "es" },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 1500,
  },
};
});
