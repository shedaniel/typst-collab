import type { AssetMeta } from "@typst-collab/shared";
import { assetUrl } from "~/lib/api";
import { neededPackFonts, packKey, type PackFont } from "~/features/fonts/fontPack";
import type { AssetRef } from "./protocol";

/** Where the compile worker fetches an asset; the worker caches the bytes by content hash. */
export const assetRef = (projectId: string, path: string, meta: Pick<AssetMeta, "hash"> & { size?: number }): AssetRef =>
  ({ url: new URL(assetUrl(projectId, path), location.origin).href, hash: meta.hash, size: meta.size });

/** Font set for a compile: default-pack fonts the sources need (small ones always), then the project's own fonts. */
export function fontSet(pack: PackFont[], sources: string[], projectFonts: AssetRef[]): AssetRef[] {
  return [...neededPackFonts(pack, sources).map((f) => ({ url: f.url, hash: packKey(f), size: f.size })), ...projectFonts];
}
