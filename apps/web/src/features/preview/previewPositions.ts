import { LruStore, sessionStorageOrNull } from "~/lib/lruStore";

export type PreviewZoom = "fit" | "page" | number;

/** Where the preview was: the page at the top of the viewport, how far (pt) the viewport top is below that page's top, zoom and spread. */
export interface PreviewPos { page: number; offsetPt: number; zoom: PreviewZoom; spread: boolean }

/** Per editor tab (project + file): the preview position that was current while that tab was active. */
export const previewTabPositions = new LruStore<PreviewPos>({ max: 120, storage: sessionStorageOrNull(), storageKey: "typst-collab:preview-tab-pos:v1" });
/** Per project: where the preview was when the project (or the preview pane) was left. */
export const previewProjectPositions = new LruStore<PreviewPos>({ max: 40, storage: sessionStorageOrNull(), storageKey: "typst-collab:preview-project-pos:v1" });

/**
 * The page under the top of the viewport and the offset into it, in points. `tops` are the page elements' offsetTop (px),
 * `pad` the gap above a page that still counts as that page.
 */
export function locateViewport(scrollTop: number, tops: readonly number[], scale: number, pad: number): { page: number; offsetPt: number } | null {
  if (!tops.length || scale <= 0) return null;
  let page = 1;
  for (let i = 0; i < tops.length; i++) if (tops[i]! - pad <= scrollTop) page = i + 1;
  return { page, offsetPt: (scrollTop - tops[page - 1]!) / scale };
}

/** Inverse of `locateViewport` for the current layout (clamped to existing pages). */
export function scrollTopFor(pos: Pick<PreviewPos, "page" | "offsetPt">, tops: readonly number[], scale: number): number | null {
  if (!tops.length) return null;
  const page = Math.max(1, Math.min(tops.length, pos.page));
  return Math.max(0, tops[page - 1]! + pos.offsetPt * scale);
}
