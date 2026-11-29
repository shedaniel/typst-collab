import type { Diagnostic } from "@typst-collab/shared";

/** Messages between the main thread and the compile worker. */
export interface AssetRef { url: string; hash: string }

/** Where the compiler is busy: fonts are loaded (and cached) at start, and again when the font set changes. */
export type BootReason = "start" | "fonts";

export type ToWorker =
  | { t: "sync"; text: Record<string, string>; removeText: string[]; assets: Record<string, AssetRef>; removeAssets: string[]; fonts: AssetRef[] }
  | { t: "compile"; id: number; main: string };

export type FromWorker =
  | { t: "ready" }
  | { t: "booting"; reason: BootReason }
  | { t: "compiled"; id: number; ok: boolean; /** artifact for the renderer; absent when compilation failed */ data: Uint8Array | null; /** "reset" replaces the document, "merge" patches it */ action: "reset" | "merge"; diagnostics: Diagnostic[]; ms: number }
  | { t: "crash"; id: number | null; message: string };
