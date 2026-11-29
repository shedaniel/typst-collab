import { useEffect, useState } from "react";
import { PreviewEngine } from "~/features/preview/engine";
import { exclusive, getRenderer } from "~/features/preview/renderer";
import type { FromWorker, ToWorker } from "~/features/preview/protocol";
import { getFontPack, neededPackFonts, packKey } from "~/features/fonts/fontPack";
import { isDarkNow } from "~/lib/uiStore";

/**
 * Rendered previews of small math snippets (equation dialog, symbol palette) through the workspace's existing compile
 * worker and the shared renderer: no second wasm instance. Results are SVG data URLs in a small LRU, keyed by source +
 * theme, so hovering back and forth never recompiles and memory stays bounded.
 *
 * When no preview is mounted (narrow screens show one pane at a time), a standalone compile worker is started on demand
 * with only the default fonts, and terminated after a minute without use, so there is never more than one extra
 * compiler alive and none while the document preview runs.
 */

export type SnippetPreview =
  | { state: "idle" }
  | { state: "loading" }
  | { state: "ok"; url: string; width: number; height: number }
  | { state: "error"; message: string }
  | { state: "unavailable"; message: string };

type Done = Exclude<SnippetPreview, { state: "idle" | "loading" }>;

const MAX_ENTRIES = 120;
const cache = new Map<string, Promise<Done>>();

const INK = { light: "#2b3047", dark: "#ebe8e1" };

/** The standalone document around a formula. */
export function snippetDocument(math: string, opts: { display: boolean; dark: boolean; size?: number }): string {
  const body = opts.display ? `$ ${math} $` : `$${math}$`;
  return `#set page(width: auto, height: auto, margin: 2pt, fill: none)\n#set text(size: ${opts.size ?? 15}pt, fill: rgb("${opts.dark ? INK.dark : INK.light}"))\n${body}\n`;
}

/** Removes anything active from the renderer's SVG; it is shown through <img>, so scripts would not run anyway. */
const clean = (svg: string) => svg.replace(/<script[\s\S]*?<\/script>/gi, "").replace(/\son\w+="[^"]*"/gi, "");

type SnippetCompile = (source: string) => Promise<{ data: Uint8Array | null; error: string | null }>;

let fallback: { worker: Worker; ready: Promise<void>; timer: number; next: number; pending: Map<number, (r: { data: Uint8Array | null; error: string | null }) => void> } | null = null;
const FALLBACK_IDLE_MS = 60_000;

function stopFallback() { if (fallback) { fallback.worker.terminate(); window.clearTimeout(fallback.timer); for (const r of fallback.pending.values()) r({ data: null, error: "stopped" }); fallback = null; } }

/** Standalone worker (same compile.worker module) used only while no preview engine exists. */
const fallbackCompile: SnippetCompile = async (source) => {
  if (!fallback) {
    const worker = new Worker(new URL("../preview/compile.worker.ts", import.meta.url), { type: "module" });
    const pending = new Map<number, (r: { data: Uint8Array | null; error: string | null }) => void>();
    const ready = getFontPack().then((p) => {
      const fonts = neededPackFonts(p.fonts, []).map((f) => ({ url: f.url, hash: packKey(f) }));
      const sync: ToWorker = { t: "sync", text: {}, removeText: [], assets: {}, removeAssets: [], fonts, paths: [] } as ToWorker;
      worker.postMessage(sync);
    });
    worker.onmessage = (e: MessageEvent<FromWorker>) => {
      const m = e.data;
      if (m.t === "snippet") { pending.get(m.id)?.({ data: m.data, error: m.error }); pending.delete(m.id); }
      else if (m.t === "crash" && m.id != null) { pending.get(m.id)?.({ data: null, error: m.message }); pending.delete(m.id); }
    };
    fallback = { worker, ready, timer: 0, next: 1, pending };
  }
  const f = fallback;
  window.clearTimeout(f.timer);
  f.timer = window.setTimeout(stopFallback, FALLBACK_IDLE_MS);
  await f.ready;
  const id = f.next++;
  return new Promise((resolve) => { f.pending.set(id, resolve); f.worker.postMessage({ t: "snippet", id, source } satisfies ToWorker); });
};

async function render(source: string): Promise<Done> {
  const engine = PreviewEngine.current;
  if (engine) stopFallback();
  const compile: SnippetCompile = engine ? (s) => engine.compileSnippet(s) : fallbackCompile;
  let res = await compile(source);
  // the compiler boots with the first document compile; give it a moment once
  if (!res.data && /not ready|starting/i.test(res.error ?? "")) { await new Promise((r) => setTimeout(r, 900)); res = await compile(source); }
  if (!res.data) {
    const message = res.error ?? "Could not render";
    return /not ready|starting|stopped/i.test(message) ? { state: "unavailable", message: "The preview engine is starting…" } : { state: "error", message };
  }
  const renderer = await getRenderer();
  const data = res.data;
  const svg = await exclusive(() => renderer.renderSvg({ format: "vector", artifactContent: data } as never));
  const s = clean(svg);
  const num = (attr: string) => Number(new RegExp(`<svg[^>]*\\s${attr}="([\\d.]+)`).exec(s)?.[1] ?? 0);
  let width = num("width"), height = num("height");
  if (!width || !height) {
    const vb = /viewBox="[\d.-]+ [\d.-]+ ([\d.]+) ([\d.]+)"/.exec(s);
    width = Number(vb?.[1] ?? 40); height = Number(vb?.[2] ?? 20);
  }
  // the SVG is sized in typographic points; show it at CSS scale (96 / 72)
  width *= 4 / 3; height *= 4 / 3;
  return { state: "ok", url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(s)}`, width, height };
}

/** Render `math` (cached). Transient failures (engine not up yet) are not cached. */
export function renderMath(math: string, opts: { display?: boolean; size?: number } = {}): Promise<Done> {
  const dark = isDarkNow();
  const source = snippetDocument(math, { display: opts.display ?? true, dark, size: opts.size });
  const hit = cache.get(source);
  if (hit) { cache.delete(source); cache.set(source, hit); return hit; }
  const p = render(source).catch((e: unknown): Done => ({ state: "error", message: e instanceof Error ? e.message : String(e) }));
  cache.set(source, p);
  void p.then((r) => { if (r.state === "unavailable") cache.delete(source); });
  while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value!);
  return p;
}

/** Debounced rendered preview of a formula for React. `null` source = nothing to show. */
export function useMathPreview(math: string | null, opts: { display?: boolean; delay?: number; size?: number } = {}): SnippetPreview {
  const [state, setState] = useState<SnippetPreview>({ state: "idle" });
  const { display = true, delay = 220, size } = opts;
  useEffect(() => {
    if (!math || !math.trim()) { setState({ state: "idle" }); return; }
    let live = true;
    setState((s) => (s.state === "ok" ? s : { state: "loading" }));
    const t = window.setTimeout(() => { void renderMath(math, { display, size }).then((r) => { if (live) setState(r); }); }, delay);
    return () => { live = false; window.clearTimeout(t); };
  }, [math, display, delay, size]);
  return state;
}
