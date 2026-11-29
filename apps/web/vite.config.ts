import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

const backend = process.env.TYPST_COLLAB_BACKEND ?? "http://localhost:3000";

export default defineConfig({
  plugins: [react()],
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
