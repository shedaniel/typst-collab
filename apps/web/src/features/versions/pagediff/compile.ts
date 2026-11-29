import { isFontPath, isTextPath, type AssetMeta, type Diagnostic } from "@typst-collab/shared";
import { getFontPack } from "~/features/fonts/fontPack";
import { fontSet } from "~/features/preview/sources";
import type { AssetRef, FromWorker, ToWorker } from "~/features/preview/protocol";

/** A project state to compile: text files, assets (by hash) and the entry file. */
export interface Snapshot { files: Record<string, string>; assets: Record<string, AssetMeta>; mainFile: string }

export class CompileError extends Error {
  constructor(message: string, readonly diagnostic: Diagnostic | null) { super(message); this.name = "CompileError"; }
}

export const cancelled = () => new DOMException("Cancelled", "AbortError");

/** Version assets may be gone from the live tree, so they are always fetched by content hash. */
const blobRef = (projectId: string, meta: Pick<AssetMeta, "hash">): AssetRef =>
  ({ url: new URL(`/api/projects/${projectId}/blobs/${meta.hash}`, location.origin).href, hash: meta.hash });

/**
 * Compiles a snapshot in its own, short-lived compiler worker (a separate wasm instance: the live preview is never
 * touched) and returns the vector artifact. The worker is terminated when done, failed or aborted.
 */
export async function compileSnapshot(projectId: string, snap: Snapshot, signal: AbortSignal): Promise<Uint8Array> {
  if (signal.aborted) throw cancelled();
  const pack = (await getFontPack()).fonts;
  const text: Record<string, string> = {};
  for (const [p, t] of Object.entries(snap.files)) if (isTextPath(p) || p === snap.mainFile) text[p] = t;
  const assets: Record<string, AssetRef> = {};
  const projectFonts: AssetRef[] = [];
  for (const [p, m] of Object.entries(snap.assets)) (isFontPath(p) ? projectFonts.push(blobRef(projectId, m)) : (assets[p] = blobRef(projectId, m)));
  const fonts = fontSet(pack, Object.values(text), projectFonts);

  const worker = new Worker(new URL("../../preview/compile.worker.ts", import.meta.url), { type: "module" });
  try {
    return await new Promise<Uint8Array>((resolve, reject) => {
      const post = (m: ToWorker) => worker.postMessage(m);
      signal.addEventListener("abort", () => reject(cancelled()), { once: true });
      worker.onerror = (e) => reject(new Error(e.message || "The compiler failed to start."));
      worker.onmessage = (e: MessageEvent<FromWorker>) => {
        const m = e.data;
        if (m.t === "ready") {
          post({ t: "sync", text, removeText: [], assets, removeAssets: [], fonts });
          post({ t: "compile", id: 1, main: snap.mainFile });
        } else if (m.t === "crash") reject(new Error(m.message));
        else if (m.t === "compiled") {
          const first = m.diagnostics.find((d) => d.severity === "error") ?? null;
          if (m.data && !first) resolve(m.data);
          else reject(new CompileError(first?.message ?? "The document did not compile.", first));
        }
      };
    });
  } finally {
    worker.terminate();
  }
}
