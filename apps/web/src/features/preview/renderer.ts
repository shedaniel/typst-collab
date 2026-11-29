import { createTypstRenderer, type RenderSession, type TypstRenderer } from "@myriaddreamin/typst.ts";
import rendererWasm from "@myriaddreamin/typst-ts-renderer/wasm?url";

/*
 * The renderer wasm is a process-wide singleton: initialising it again (a second page view, StrictMode, switching
 * project) swaps the instance under every live session and corrupts them. So there is ONE renderer, created once,
 * and every call into it from every page view (and the version diff) goes through one FIFO lock.
 */
let sharedRenderer: Promise<TypstRenderer> | null = null;
export const getRenderer = () => (sharedRenderer ??= (async () => {
  const r = createTypstRenderer();
  // wasm-bindgen's init takes `{ module_or_path }` (a bare URL works but logs a deprecation warning).
  await r.init({ getModule: () => ({ module_or_path: rendererWasm }) as unknown as string });
  return r;
})());

let lock: Promise<unknown> = Promise.resolve();
/** Run `fn` with exclusive access to the shared renderer. */
export const exclusive = <T>(fn: () => Promise<T> | T): Promise<T> => {
  const run = lock.then(fn, fn);
  lock = run.catch(() => undefined);
  return run;
};

/**
 * A render session that lives until `release()`; for long-lived views. Creating and freeing a session are calls into
 * the renderer too, so both happen under the lock: never while another view's (async) render holds a borrow on it.
 */
export async function openSession(): Promise<{ renderer: TypstRenderer; session: RenderSession; release(): void }> {
  const renderer = await getRenderer();
  return exclusive(() => new Promise((resolve, reject) => {
    let free!: () => void;
    const held = new Promise<void>((r) => { free = r; });
    // resolves once the session is freed (runWithSession frees it after the callback returns)
    const done: Promise<unknown> = renderer.runWithSession(async (session) => {
      resolve({ renderer, session, release: () => void exclusive(async () => { free(); await done.catch(() => undefined); }) });
      await held;
    });
    done.catch(reject); // a failed create must not keep the lock forever
  }));
}

/** Rasterise one page of a session to a canvas (caller holds the lock). */
export async function drawPage(renderer: TypstRenderer, session: RenderSession, page: number, pixelPerPt: number, size: { w: number; h: number }, semantics = false) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(size.w * pixelPerPt));
  canvas.height = Math.max(1, Math.ceil(size.h * pixelPerPt));
  const res = await renderer.renderCanvas({ renderSession: session, canvas: canvas.getContext("2d")!, pageOffset: page, pixelPerPt, backgroundColor: "#ffffff", dataSelection: { body: true, semantics } });
  return { canvas, semantics: res.htmlSemantics?.[0] ?? "" };
}
