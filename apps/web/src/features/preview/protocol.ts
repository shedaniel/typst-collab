import type { Diagnostic } from "@typst-collab/shared";
import type { DocRegions, RawPageGeometry } from "./overlays/geometry";
import type { BootEvent } from "./bootProgress";

/** Messages between the main thread and the compile worker. */
export interface AssetRef { url: string; hash: string; /** bytes, when known (font pack): for progress */ size?: number }

/** Where the compiler is busy: fonts are loaded (and cached) at start, and again when the font set changes. */
export type BootReason = "start" | "fonts";

export type ToWorker =
  | { t: "sync"; text: Record<string, string>; removeText: string[]; assets: Record<string, AssetRef>; removeAssets: string[]; fonts: AssetRef[]; /** every path in the project (sources, assets, anything else), for "file not found" detection */ paths?: string[] }
  /** start fetching the compiler (and these fonts) now; boots nothing. Sent early so the download overlaps everything else. */
  | { t: "warm"; fonts: AssetRef[]; /** why the server font list was not used, for the fonts step */ fontNote?: string }
  /** The page is downloading the compiler once for everybody: wait for `module` (or `module-failed`) instead of fetching it here. */
  | { t: "module-pending" }
  | { t: "module"; module: WebAssembly.Module }
  | { t: "module-failed" }
  | { t: "compile"; id: number; main: string }
  /** page margins + outline/footnote/bibliography regions of the current sources (see overlays/geometry.ts) */
  | { t: "probe"; id: number; main: string }
  /** a small standalone document (equation previews, symbol glyphs); compiled to vector without touching the preview state */
  | { t: "snippet"; id: number; source: string };

export type FromWorker =
  | { t: "ready" }
  /** progress of the compiler download, fonts and assets */
  | { t: "boot"; ev: BootEvent }
  | { t: "log"; line: string }
  /** a fetch the worker made was refused (401/403): the page decides what that means (sign in again) */
  | { t: "auth"; status: number }
  /** A download was told to slow down (429 / 503 busy): the worker waits `wait` seconds and tries again; the page shows a countdown. */
  | { t: "ratelimit"; wait: number }
  | { t: "booting"; reason: BootReason }
  | { t: "compiled"; id: number; ok: boolean; /** artifact for the renderer; absent when compilation failed */ data: Uint8Array | null; /** "reset" replaces the document, "merge" patches it */ action: "reset" | "merge"; diagnostics: Diagnostic[]; ms: number; /** assets whose content could not be fetched from storage */ missing: string[] }
  | { t: "probe"; id: number; pages: RawPageGeometry[] | null; regions: DocRegions | null }
  | { t: "snippet"; id: number; data: Uint8Array | null; error: string | null }
  /** `fatal`: the wasm instance is poisoned (trap, broken borrow): the engine must replace the worker. `trace`: last wasm calls. */
  | { t: "crash"; id: number | null; message: string; fatal?: boolean; trace?: string[] };
