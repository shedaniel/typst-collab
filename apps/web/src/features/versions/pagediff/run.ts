import { drawPage, exclusive, openSession } from "~/features/preview/renderer";
import { cancelled, compileSnapshot, type Snapshot } from "./compile";
import { pageStatus, type Box, type PageStatus } from "./diff";
import type { DiffRequest, DiffResponse } from "./diff.worker";

/** One side of a page pair, as a display image (object URL owned by the caller). */
export interface PageImage { url: string; width: number; height: number }

export interface PageDiff {
  index: number;
  a: PageImage | null;
  b: PageImage | null;
  status: PageStatus;
  ratio: number;
  /** changed regions as fractions (0..1) of the union frame */
  boxes: Box[];
  /** union frame in px */
  width: number;
  height: number;
}

export type Progress =
  | { step: "compile"; side: "a" | "b" }
  | { step: "render"; done: number; total: number };

const PPP = 1.5;
const MAX_SIDE = 2400;

/**
 * Compiles both snapshots (one after the other, each in its own throwaway compiler), then renders page pairs with the
 * shared renderer and diffs them in a worker. Only one pair of full rasters exists at a time; pages are reported as
 * they finish. Everything is released on completion, error or abort.
 */
export async function runPageDiff(projectId: string, a: Snapshot, b: Snapshot, opts: { signal: AbortSignal; onProgress(p: Progress): void; onPage(p: PageDiff): void }): Promise<void> {
  const { signal } = opts;
  opts.onProgress({ step: "compile", side: "a" });
  const dataA = await compileSnapshot(projectId, a, signal);
  opts.onProgress({ step: "compile", side: "b" });
  const dataB = await compileSnapshot(projectId, b, signal);
  if (signal.aborted) throw cancelled();

  const sa = await openSession(), sb = await openSession();
  const worker = new Worker(new URL("./diff.worker.ts", import.meta.url), { type: "module" });
  const abortWorker = () => worker.terminate();
  signal.addEventListener("abort", abortWorker, { once: true });
  try {
    const [sizesA, sizesB] = await exclusive(() => [sa, sb].map((s, i) => {
      s.renderer.manipulateData({ renderSession: s.session, action: "reset", data: i === 0 ? dataA : dataB });
      return s.renderer.retrievePagesInfoFromSession(s.session).map((p) => ({ w: p.width, h: p.height }));
    }));
    const total = Math.max(sizesA!.length, sizesB!.length);
    let seq = 0;
    for (let i = 0; i < total; i++) {
      if (signal.aborted) throw cancelled();
      opts.onProgress({ step: "render", done: i, total });
      // one scale for both sides, so the rasters line up pixel for pixel
      const side = Math.max(...[sizesA![i], sizesB![i]].flatMap((s) => (s ? [s.w, s.h] : [])));
      const ppp = Math.min(PPP, MAX_SIDE / side);
      const [ra, rb] = await exclusive(async () => {
        const one = async (s: typeof sa, size: { w: number; h: number } | undefined) => {
          if (!size) return null;
          const { canvas } = await drawPage(s.renderer, s.session, i, ppp, size);
          return canvas;
        };
        return [await one(sa, sizesA![i]), await one(sb, sizesB![i])];
      });
      if (signal.aborted) throw cancelled();
      const raster = (c: HTMLCanvasElement | null) => (c ? { width: c.width, height: c.height, data: c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data } : null);
      const req: DiffRequest = { id: ++seq, a: raster(ra!), b: raster(rb!) };
      const transfer = [req.a?.data.buffer, req.b?.data.buffer].filter((x): x is ArrayBuffer => !!x);
      const [result, imgA, imgB] = await Promise.all([
        new Promise<DiffResponse["result"]>((resolve, reject) => {
          worker.onmessage = (e: MessageEvent<DiffResponse>) => { if (e.data.id === req.id) resolve(e.data.result); };
          worker.onerror = (e) => reject(new Error(e.message || "The diff worker failed."));
          signal.addEventListener("abort", () => reject(cancelled()), { once: true });
          worker.postMessage(req, transfer);
        }),
        toImage(ra!), toImage(rb!),
      ]);
      if (signal.aborted) { for (const im of [imgA, imgB]) if (im) URL.revokeObjectURL(im.url); throw cancelled(); }
      const { width, height } = result;
      opts.onPage({
        index: i, a: imgA, b: imgB, width, height, ratio: result.ratio,
        status: pageStatus(!!ra, !!rb, result.ratio),
        boxes: result.boxes.map((bx) => ({ x: bx.x / width, y: bx.y / height, w: bx.w / width, h: bx.h / height })),
      });
    }
    opts.onProgress({ step: "render", done: total, total });
  } finally {
    signal.removeEventListener("abort", abortWorker);
    worker.terminate();
    sa.release();
    sb.release();
  }
}

/** Encode a page canvas for display; the canvas memory is freed right after. */
function toImage(c: HTMLCanvasElement | null): Promise<PageImage | null> {
  if (!c) return Promise.resolve(null);
  return new Promise((resolve) => c.toBlob((blob) => {
    const out = blob ? { url: URL.createObjectURL(blob), width: c.width, height: c.height } : null;
    c.width = c.height = 0;
    resolve(out);
  }, "image/png"));
}
