import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { statSync } from "node:fs";

/** Size of the compiler wasm (decoded), so the download can show "x / y MB" even when a proxy compresses it. */
const compilerWasmBytes = (() => {
  try { return statSync(fileURLToPath(new URL("./node_modules/@myriaddreamin/typst-ts-web-compiler/pkg/typst_ts_web_compiler_bg.wasm", import.meta.url))).size; } catch { return 0; }
})();

const backend = process.env.TYPST_COLLAB_BACKEND ?? "http://localhost:3000";

export default defineConfig({
  plugins: [react()],
  define: { __COMPILER_WASM_BYTES__: JSON.stringify(compilerWasmBytes) },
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
});
