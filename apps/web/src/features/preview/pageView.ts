import { sanitizeLayer } from "~/lib/sanitize";
import { locateViewport, scrollTopFor, type PreviewPos } from "./previewPositions";
import type { RenderSession, TypstRenderer } from "@myriaddreamin/typst.ts";
import { drawPage, exclusive, openSession } from "./renderer";
import { buildPageText, indexOfWord, norm, yAt, type PageText } from "./mapping/textMatch";
import type { DocPoint } from "./mapping/lspJump";
import type { PreviewClick } from "./mapping/jump";
import { MIN_MATCH_CHARS } from "./mapping/regions";
import { clampZoom, pinch, wheelFactor } from "./zoom";
import { anchorScroll, liveTransform, PAD } from "./pageLayout";

/** CSS px per Typst point at 100% zoom (96 dpi / 72 pt). */
export const CSS_PER_PT = 96 / 72;
const MAX_CANVAS_SIDE = 8192;
/** Largest canvas (pixels) one page may get: keeps a 300% zoom on a retina screen from asking for a 130 MB bitmap. */
const MAX_PIXELS = 16_000_000;
const MAX_PIXELS_COARSE = 8_000_000;
/** Pixels of canvases that stay allocated for pages that scrolled out of the render margin (farthest are freed first). */
const KEEP_OFFSCREEN_PIXELS = 40_000_000;
/** The text layer is laid out at this many px per pt and scaled with a transform (see `makeSem`). */
const SEM_UNIT = 4;
/** No zoom / resize input for this long: the live (transform-only) state is committed to real layout. */
const SETTLE_MS = 140;
/** How far a gesture's transform may stray from the committed layout before it is committed in between. */
const MAX_LIVE_RATIO = 2;
/** Same for pane resizes, which are cheap enough to follow live: this only delays overlays, store updates and re-rasterising. */
const RESIZE_SETTLE_MS = 120;

interface Slot {
  el: HTMLDivElement;
  /** canvas + text layer */
  paint: HTMLDivElement;
  /** overlay layer (guides, rulers): never touched by redraws */
  ov: HTMLDivElement;
  /** the canvas currently shown and the text layer (kept across re-rasterisations at a new scale; rebuilt per document generation) */
  canvas: HTMLCanvasElement | null;
  sem: HTMLElement | null;
  semGen: number;
  /** document generation + scale the current canvas was drawn at */
  drawn: { gen: number; ppp: number } | null;
  visible: boolean;
}

/** A Ctrl/Cmd+wheel or pinch zoom in progress: the pages container carries a transform, layout is untouched until `commitGesture`. */
interface Gesture {
  /** committed layout scale and the real page offsets at it */
  s0: number;
  left0: number[];
  top0: number[];
  scroll0: { x: number; y: number };
  rect: DOMRect;
  view: { w: number; h: number };
  /** the transform on screen */
  live: { r: number; tx: number; ty: number };
  /** latest requested zoom (a factor, 1 = 100%), applied on the next frame */
  zoom: number;
  pending: { zoom: number; cx: number; cy: number } | null;
  scale: number;
  anchor: { page: number; x: number; y: number } | null;
  point: { x: number; y: number };
  raf: number;
  timer: number;
}

const round3 = (z: number) => Math.round(z * 1000) / 1000;
/** Let input and paint run between two page renders. */
const yieldToMain = () => new Promise<void>((r) => setTimeout(r, 0));

const SAFE_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
const LOCATION = /handleTypstLocation\(this,\s*(\d+),\s*([\d.]+),\s*([\d.]+)\)/;
const SPAN_POS = /left:\s*calc\(var\(--data-text-width\)\s*\*\s*([\d.]+)\).*?top:\s*calc\(var\(--data-text-height\)\s*\*\s*([\d.]+)\)/;

/**
 * The renderer's text/link layer as inert DOM: selectable text, plus links. Inline handlers are stripped (we handle
 * clicks ourselves); external hrefs are limited to http, https and mailto; internal links carry page + position.
 */
function buildSemantics(html: string): HTMLElement {
  const layer = document.createElement("div");
  layer.className = "pv-sem";
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  for (const el of tpl.content.querySelectorAll("*")) {
    for (const attr of [...el.attributes]) if (attr.name.startsWith("on") && attr.name !== "onclick") el.removeAttribute(attr.name);
  }
  for (const a of tpl.content.querySelectorAll<HTMLAnchorElement>("a.typst-content-link")) {
    const m = LOCATION.exec(a.getAttribute("onclick") ?? "");
    a.removeAttribute("onclick");
    const href = a.getAttribute("href") ?? "#";
    if (m) {
      a.dataset.page = m[1]; a.dataset.x = m[2]; a.dataset.y = m[3];
      a.setAttribute("href", "#");
      a.setAttribute("aria-label", `Go to page ${m[1]}`);
      a.title = `Go to page ${m[1]}`;
    } else {
      let ok = false;
      try { ok = SAFE_PROTOCOLS.has(new URL(href, location.href).protocol) && href !== "#"; } catch { /* malformed */ }
      if (ok) { a.dataset.external = href; a.title = href; a.setAttribute("aria-label", `Open ${href}`); a.removeAttribute("target"); a.setAttribute("href", href); a.rel = "noopener noreferrer"; }
      else { a.removeAttribute("href"); a.removeAttribute("target"); }
    }
  }
  layer.append(tpl.content);
  sanitizeLayer(layer); // the document's own text and links reach this layer: no scripts or handlers, whatever it contains
  return layer;
}

/** Offset of the character under a point inside a text node of `el`, if the browser can tell. */
function caretOffset(el: Element, x: number, y: number): number | null {
  const d = document as Document & { caretPositionFromPoint?(x: number, y: number): { offsetNode: Node; offset: number } | null };
  const pos = d.caretPositionFromPoint?.(x, y);
  if (pos && el.contains(pos.offsetNode)) return pos.offset;
  const range = document.caretRangeFromPoint?.(x, y);
  if (range && el.contains(range.startContainer)) return range.startOffset;
  return null;
}

export interface PageViewEvents {
  onPages(count: number): void;
  onPage(current: number): void;
  onError(message: string): void;
  /** Cmd/Ctrl-click on the pages. */
  onSourceJump(click: PreviewClick): void;
  onBack(depth: number): void;
  /** A gesture (pinch, Ctrl/Cmd+wheel) settled on a new zoom. */
  onZoom(zoom: number): void;
  /** The zoom a gesture is heading to, every frame while it lasts (percent): only for a label, nothing else may follow it. */
  onLiveZoom?(percent: number): void;
  /** Page boxes moved or resized (zoom, spread, resize, new page sizes): overlays re-align. */
  onLayout(): void;
  /** A new document generation was applied. */
  onRendered(gen: number): void;
  /** The reader scrolled the pages themselves (not us). */
  onUserScroll(): void;
}

export type ZoomSetting = "fit" | "page" | number;

/**
 * Continuous page view. Pages are positioned from the document's page sizes immediately; only pages near the
 * viewport are rasterised (vector -> canvas, double-buffered so updates never flash), and sharpness follows zoom + DPR.
 */
export class PageView {
  private renderer: TypstRenderer | null = null;
  private session: RenderSession | null = null;
  private releaseSession: (() => void) | null = null;
  private slots: Slot[] = [];
  private sizes: { w: number; h: number }[] = [];
  private maxW = 1;
  private maxH = 1;
  private gen = 0;
  /** The scale the DOM is laid out at (px per pt). A zoom gesture runs ahead of it with a transform until it commits. */
  private scale = CSS_PER_PT;
  private zoom: ZoomSetting = "fit";
  private spread = false;
  private io: IntersectionObserver;
  private ro: ResizeObserver;
  private raf = 0;
  private zoomTimer = 0;
  private resizeTimer = 0;
  private destroyed = false;
  private ready: Promise<void>;
  private current = 1;
  private backStack: number[] = [];
  private textIndex = new Map<number, PageText>();
  private indexGen = -1;
  private lastUserInput = 0;
  private holdUntil = 0;
  private hovering = false;
  private touch: { dist: number; zoom: number } | null = null;
  private gesture: Gesture | null = null;
  /** a pane resize is being followed live (layout only; overlays, store and rasterising wait for it to settle) */
  private resizing = false;
  /** raster scheduler: `dirty` asks the running pass to re-plan, `runner` is the pass loop */
  private dirty = false;
  private runner: Promise<void> | null = null;
  private reportedGen = -1;

  constructor(private scroller: HTMLElement, private pagesEl: HTMLElement, private ev: PageViewEvents) {
    this.io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const slot = this.slots.find((s) => s.el === e.target);
        if (slot) slot.visible = e.isIntersecting;
      }
      this.scheduleRender();
    }, { root: scroller, rootMargin: "900px 0px" });
    this.ro = new ResizeObserver(() => this.onResize());
    this.ro.observe(scroller);
    scroller.addEventListener("scroll", this.onScroll, { passive: true });
    pagesEl.addEventListener("click", this.onClick);
    for (const ev of ["wheel", "touchmove", "pointerdown", "keydown"]) scroller.addEventListener(ev, this.markUserInput, { passive: true });
    // zoom gestures must be able to cancel the browser's own page zoom: non-passive
    scroller.addEventListener("wheel", this.onWheel, { passive: false });
    scroller.addEventListener("touchstart", this.onTouchStart, { passive: false });
    scroller.addEventListener("touchmove", this.onTouchMove, { passive: false });
    scroller.addEventListener("touchend", this.onTouchEnd);
    scroller.addEventListener("gesturestart", this.onGestureStart as EventListener, { passive: false });
    scroller.addEventListener("gesturechange", this.onGestureChange as EventListener, { passive: false });
    scroller.addEventListener("pointerenter", this.onEnter);
    scroller.addEventListener("pointerleave", this.onLeave);
    this.ready = this.boot();
  }

  private async boot() {
    const { renderer, session, release } = await openSession();
    if (this.destroyed) { release(); return; }
    this.renderer = renderer;
    this.session = session;
    this.releaseSession = release;
  }

  /**
   * Apply a compiler artifact. "reset" replaces the document, "merge" patches it incrementally. Resolves once the
   * visible pages show it (or a newer state superseded this one). The renderer lock is held only for the data swap and
   * then for one page at a time, so thumbnails and the next compile are never stuck behind a whole pass.
   */
  async update(data: Uint8Array, action: "reset" | "merge"): Promise<void> {
    await this.ready; // (outside the lock: getting the session takes the lock itself)
    this.flushLive(); // a gesture's transform describes the old page set
    await exclusive(async () => {
      if (this.destroyed || !this.renderer || !this.session) return;
      try {
        this.renderer.manipulateData({ renderSession: this.session, action, data });
        const infos = this.renderer.retrievePagesInfoFromSession(this.session);
        this.sizes = infos.map((p) => ({ w: p.width, h: p.height }));
        this.maxW = Math.max(1, ...this.sizes.map((s) => s.w));
        this.maxH = Math.max(1, ...this.sizes.map((s) => s.h));
        this.gen++;
        this.layout();
      } catch (e) {
        console.error("[preview] update failed", e);
        this.ev.onError(e instanceof Error ? e.message : String(e));
      }
    });
    this.kick();
    while (this.runner) await this.runner;
  }

  setZoom(zoom: ZoomSetting) {
    if (typeof zoom === "number" && typeof this.zoom === "number" && Math.abs(zoom - this.zoom) < 1e-4) return;
    this.flushLive();
    this.zoom = zoom;
    this.applyZoom();
  }

  setSpread(spread: boolean) {
    this.flushLive();
    this.spread = spread;
    this.pagesEl.classList.toggle("is-spread", spread);
    this.applyZoom();
  }

  /** The zoom as the reader sees it (a gesture's target while one is running). */
  get zoomPercent() { return this.sizes.length ? Math.round(this.zoomFactor * 100) : 100; }
  get zoomFactor() { return this.gesture ? this.gesture.zoom : this.scale / CSS_PER_PT; }
  get pageCount() { return this.sizes.length; }
  get generation() { return this.gen; }
  get currentPage() { return this.current; }
  /** Page sizes in pt. */
  get pageSizes(): readonly { w: number; h: number }[] { return this.sizes; }
  /** CSS px per pt of the laid-out pages (overlays and offsets are in this scale). */
  get pxPerPt() { return this.scale; }
  /** The overlay layer of a page (absolute, inset 0, pointer-events none), for guides and rulers. */
  overlayOf(page: number): HTMLDivElement | null { return this.slots[page - 1]?.ov ?? null; }

  /* ---- saved positions ---- */

  /** Keep follow-cursor and synced scroll from moving the view for `ms` (a position was just restored); manual input ends it. */
  hold(ms: number) { this.holdUntil = performance.now() + ms; }
  get holding() { return performance.now() < this.holdUntil; }

  private pageTops() { return this.slots.map((s) => s.el.offsetTop); }

  /** Where the viewport is, as page + offset within the page (not raw pixels) plus zoom and spread. */
  viewport(): PreviewPos | null {
    this.flushLive();
    const loc = locateViewport(this.scroller.scrollTop, this.pageTops(), this.scale, PAD);
    return loc ? { ...loc, zoom: this.zoom, spread: this.spread } : null;
  }

  /** Put the viewport back: zoom and spread first (layout is synchronous), then the page offset. No recompile, no re-render of unchanged pages. */
  restoreViewport(pos: PreviewPos) {
    if (pos.spread !== this.spread) this.setSpread(pos.spread);
    this.setZoom(pos.zoom);
    const top = scrollTopFor(pos, this.pageTops(), this.scale);
    if (top != null) this.scroller.scrollTo({ top, behavior: "instant" });
  }

  goToPage(n: number, smooth = true) {
    this.flushLive();
    const slot = this.slots[Math.max(0, Math.min(this.slots.length - 1, n - 1))];
    if (slot) this.scroller.scrollTo({ top: slot.el.offsetTop - PAD / 2, behavior: smooth ? "smooth" : "instant" });
  }

  /** Rasterise one page (for thumbnails, presentation, PNG export). */
  async renderPage(page: number, pixelPerPt: number): Promise<HTMLCanvasElement | null> {
    await this.ready;
    return exclusive(async () => {
      const size = this.sizes[page - 1];
      if (this.destroyed || !this.renderer || !this.session || !size) return null;
      const ppp = Math.min(pixelPerPt, MAX_CANVAS_SIDE / Math.max(size.w, size.h));
      return (await drawPage(this.renderer, this.session, page - 1, ppp, size)).canvas;
    });
  }

  async renderPng(page: number, pixelPerPt = 3): Promise<Blob | null> {
    const canvas = await this.renderPage(page, pixelPerPt);
    return canvas ? new Promise((res) => canvas.toBlob(res, "image/png")) : null;
  }

  destroy() {
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
    window.clearTimeout(this.zoomTimer);
    window.clearTimeout(this.resizeTimer);
    if (this.gesture) { cancelAnimationFrame(this.gesture.raf); window.clearTimeout(this.gesture.timer); this.gesture = null; }
    this.io.disconnect();
    this.ro.disconnect();
    this.scroller.removeEventListener("scroll", this.onScroll);
    this.pagesEl.removeEventListener("click", this.onClick);
    for (const ev of ["wheel", "touchmove", "pointerdown", "keydown"]) this.scroller.removeEventListener(ev, this.markUserInput);
    this.scroller.removeEventListener("wheel", this.onWheel);
    this.scroller.removeEventListener("touchstart", this.onTouchStart);
    this.scroller.removeEventListener("touchmove", this.onTouchMove);
    this.scroller.removeEventListener("touchend", this.onTouchEnd);
    this.scroller.removeEventListener("gesturestart", this.onGestureStart as EventListener);
    this.scroller.removeEventListener("gesturechange", this.onGestureChange as EventListener);
    this.scroller.removeEventListener("pointerenter", this.onEnter);
    this.scroller.removeEventListener("pointerleave", this.onLeave);
    this.pagesEl.replaceChildren();
    // free the session only once every queued render against the shared renderer has finished
    void exclusive(() => { this.session = null; });
    this.releaseSession?.();
  }

  /* ---- layout ---- */

  private layout() {
    while (this.slots.length < this.sizes.length) {
      const el = document.createElement("div");
      el.className = "pv-page";
      el.dataset.page = String(this.slots.length + 1);
      const paint = document.createElement("div");
      paint.className = "pv-paint";
      const ov = document.createElement("div");
      ov.className = "pv-ov";
      ov.setAttribute("aria-hidden", "true");
      el.append(paint, ov);
      const slot: Slot = { el, paint, ov, canvas: null, sem: null, semGen: -1, drawn: null, visible: false };
      this.slots.push(slot);
      this.pagesEl.append(el);
      this.io.observe(el);
    }
    while (this.slots.length > this.sizes.length) {
      const s = this.slots.pop()!;
      this.io.unobserve(s.el);
      s.el.remove();
    }
    this.setScale(this.targetScale());
    this.notifyLayout();
  }

  private targetScale(): number {
    if (typeof this.zoom === "number") return clampZoom(this.zoom) * CSS_PER_PT;
    const cols = this.spread ? 2 : 1;
    const byWidth = (this.scroller.clientWidth - PAD * 2 - (cols - 1) * PAD) / (this.maxW * cols);
    if (this.zoom === "fit") return Math.max(0.2, byWidth);
    return Math.max(0.2, Math.min(byWidth, (this.scroller.clientHeight - PAD * 2) / this.maxH));
  }

  /** A discrete zoom / spread change (buttons, keys, fit toggles, restored positions): lay out now, keep the scroll position's share. */
  private applyZoom() {
    const prev = this.scale;
    const ratio = this.scroller.scrollHeight ? this.scroller.scrollTop / this.scroller.scrollHeight : 0;
    const next = this.targetScale();
    if (next === prev && this.sizes.length === this.slots.length) return;
    this.setScale(next);
    this.scroller.scrollTo({ top: ratio * this.scroller.scrollHeight, behavior: "instant" });
    this.notifyLayout();
    this.settleRender();
  }

  /**
   * Lay the pages out at `scale`: width and height of each page box, and nothing else. The text layers are scaled with
   * their own `transform` (non-inherited, so the thousands of text spans inside are never restyled), and the guides read
   * `--px-per-pt` from their own layer only. This is what keeps a zoom step or a splitter drag at one cheap layout.
   */
  private setScale(scale: number) {
    this.scale = scale;
    for (let i = 0; i < this.sizes.length; i++) {
      const slot = this.slots[i], s = this.sizes[i]!;
      if (!slot) continue;
      slot.el.style.width = `${s.w * scale}px`;
      slot.el.style.height = `${s.h * scale}px`;
      slot.ov.style.setProperty("--px-per-pt", String(scale));
      if (slot.sem) slot.sem.style.transform = `scale(${scale / SEM_UNIT})`;
    }
  }

  /** Tell the app that the page boxes changed for good (count, size, scale): zoom label, overlays. Never called per gesture step. */
  private notifyLayout() {
    this.ev.onPages(this.sizes.length);
    this.ev.onLayout();
  }

  /* ---- live (transform-only) state: zoom gestures and pane resizes ---- */

  private get isLive() { return this.gesture !== null || this.resizing; }

  /** Commit whatever is still live (a gesture's transform, a resize's pending notifications) so the DOM is the truth again. */
  private flushLive() {
    if (this.gesture) this.commitGesture();
    if (this.resizing) this.commitResize();
  }

  /**
   * The pane changed size (splitter, window, sidebar). In the fit modes the scale follows it right away (one layout of
   * the page boxes; the canvases are just stretched), but nothing heavy runs per frame: overlays, the store and
   * re-rasterising wait until the resizing has stopped for a moment.
   */
  private onResize() {
    if (this.zoom !== "fit" && this.zoom !== "page") return;
    if (this.gesture || !this.sizes.length) return;
    const next = this.targetScale();
    if (next === this.scale && this.sizes.length === this.slots.length) return;
    this.resizing = true;
    const ratio = this.scroller.scrollHeight ? this.scroller.scrollTop / this.scroller.scrollHeight : 0;
    this.setScale(next);
    this.scroller.scrollTo({ top: ratio * this.scroller.scrollHeight, behavior: "instant" });
    window.clearTimeout(this.resizeTimer);
    this.resizeTimer = window.setTimeout(() => this.commitResize(), RESIZE_SETTLE_MS);
  }

  private commitResize() {
    window.clearTimeout(this.resizeTimer);
    if (!this.resizing) return;
    this.resizing = false;
    this.notifyLayout();
    this.scheduleRender();
  }

  /* ---- zoom gestures ---- */

  /**
   * Zoom to `zoom`, keeping the document point under (clientX, clientY) where it is. Callable at wheel / pinch rate:
   * it only records the request. The pages container gets a compositor transform once per frame (`stepGesture`), and
   * the real layout, scroll position, overlays, store and canvases follow when the input pauses (`commitGesture`).
   */
  zoomAt(zoom: number, clientX: number, clientY: number) {
    const next = round3(clampZoom(zoom));
    if (!this.sizes.length) { this.zoom = next; this.ev.onZoom(next); return; }
    if (this.resizing) this.commitResize();
    const g = (this.gesture ??= this.beginGesture());
    g.pending = { zoom: next, cx: clientX, cy: clientY };
    g.zoom = next;
    if (!g.raf) g.raf = requestAnimationFrame(() => { g.raf = 0; this.stepGesture(); });
    window.clearTimeout(g.timer);
    g.timer = window.setTimeout(() => this.commitGesture(), SETTLE_MS);
  }

  private beginGesture(): Gesture {
    this.pagesEl.classList.add("is-zooming");
    return {
      s0: this.scale, left0: this.slots.map((s) => s.el.offsetLeft), top0: this.slots.map((s) => s.el.offsetTop),
      scroll0: { x: this.scroller.scrollLeft, y: this.scroller.scrollTop }, rect: this.scroller.getBoundingClientRect(),
      view: { w: this.scroller.clientWidth, h: this.scroller.clientHeight },
      live: { r: 1, tx: 0, ty: 0 }, zoom: this.scale / CSS_PER_PT, pending: null, scale: this.scale, anchor: null, point: { x: 0, y: 0 }, raf: 0, timer: 0,
    };
  }

  /** One frame of a gesture: a single transform write, no layout reads, no store or React work. */
  private stepGesture() {
    const g = this.gesture;
    if (!g?.pending) return;
    const p = g.pending;
    g.pending = null;
    g.scale = p.zoom * CSS_PER_PT;
    g.point = { x: p.cx - g.rect.left, y: p.cy - g.rect.top };
    const t = liveTransform({
      sizes: this.sizes, spread: this.spread, s0: g.s0, left0: g.left0, top0: g.top0, scroll0: g.scroll0, view: g.view,
      s1: g.scale, point: g.point, prev: g.live,
    });
    g.live = { r: t.r, tx: t.tx, ty: t.ty };
    g.anchor = t.anchor;
    this.pagesEl.style.transform = `translate(${t.tx}px, ${t.ty}px) scale(${t.r})`;
    this.ev.onLiveZoom?.(Math.round(p.zoom * 100));
    // A transform scales the page gaps and padding too, so far from the committed scale the pages drift away from where real layout
    // puts them. Past a factor of two either way, land the gesture (cheap: one layout) and carry on from the new state.
    if (t.r > MAX_LIVE_RATIO || t.r < 1 / MAX_LIVE_RATIO) this.commitGesture();
  }

  /** The input paused: drop the transform, lay the pages out at the final scale, put the anchor back under the pointer, then tell the app. */
  private commitGesture() {
    const g = this.gesture;
    if (!g) return;
    window.clearTimeout(g.timer);
    cancelAnimationFrame(g.raf);
    if (g.pending) this.stepGesture();
    this.gesture = null;
    this.pagesEl.style.transform = "";
    this.pagesEl.classList.remove("is-zooming");
    this.zoom = g.zoom;
    this.setScale(g.scale);
    const slot = g.anchor && this.slots[g.anchor.page];
    if (g.anchor && slot) this.scroller.scrollTo({ ...anchorScroll(g.anchor, slot.el.offsetLeft, slot.el.offsetTop, g.scale, g.point), behavior: "instant" });
    this.notifyLayout();
    this.ev.onZoom(g.zoom);
    this.settleRender();
  }

  private onWheel = (e: WheelEvent) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault(); // trackpad pinch arrives as ctrl+wheel: never let it zoom the whole app
    this.zoomAt(this.zoomFactor * wheelFactor(e.deltaY, e.deltaMode), e.clientX, e.clientY);
  };

  private gestureBase = 1;
  private onGestureStart = (e: Event & { scale?: number }) => { e.preventDefault(); this.gestureBase = this.zoomFactor; };
  private onGestureChange = (e: Event & { scale?: number; clientX?: number; clientY?: number }) => {
    e.preventDefault();
    this.zoomAt(this.gestureBase * (e.scale ?? 1), e.clientX ?? 0, e.clientY ?? 0);
  };

  private onTouchStart = (e: TouchEvent) => {
    if (e.touches.length !== 2) { this.touch = null; return; }
    this.touch = { dist: pinch(e.touches[0]!, e.touches[1]!).dist, zoom: this.zoomFactor };
  };
  private onTouchMove = (e: TouchEvent) => {
    if (!this.touch || e.touches.length !== 2) return;
    e.preventDefault();
    const p = pinch(e.touches[0]!, e.touches[1]!);
    if (this.touch.dist > 0) this.zoomAt(this.touch.zoom * (p.dist / this.touch.dist), p.x, p.y);
  };
  private onTouchEnd = (e: TouchEvent) => { if (e.touches.length < 2) this.touch = null; };

  /* ---- drawing ---- */

  /** Ask for a raster pass on the next frame (coalesced: scrolling fires this at intersection-observer rate). */
  private scheduleRender() {
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(() => this.kick());
  }

  /** Rasterise after the layout has been stable for a moment (successive discrete zoom steps coalesce). */
  private settleRender() {
    window.clearTimeout(this.zoomTimer);
    this.zoomTimer = window.setTimeout(() => this.scheduleRender(), 80);
  }

  /**
   * Start a pass, or tell the running one to re-plan. A pass never starts or continues while something is live (the
   * commit kicks again), and every pass re-checks `dirty` and the document generation before each page, so work made
   * stale by a newer scale, scroll or document is dropped at the next page boundary instead of piling up.
   */
  private kick() {
    this.dirty = true;
    if (this.runner || this.destroyed) return;
    this.runner = this.run().finally(() => { this.runner = null; if (this.dirty && !this.destroyed) this.kick(); });
  }

  private async run() {
    while (this.dirty && !this.destroyed) {
      this.dirty = false;
      if (this.isLive) return;
      await this.pass();
    }
  }

  /** CSS px of canvas per pt for page i: sharp for the screen's pixel ratio, within the per-page pixel budget. */
  private pixelPerPt(i: number) {
    const s = this.sizes[i]!;
    const coarse = matchMedia("(pointer: coarse)").matches; // phones: cap the canvas memory
    const want = this.scale * Math.min(window.devicePixelRatio || 1, coarse ? 2 : 3);
    const byArea = Math.sqrt((coarse ? MAX_PIXELS_COARSE : MAX_PIXELS) / (s.w * s.h));
    return Math.min(want, MAX_CANVAS_SIDE / Math.max(s.w, s.h), byArea);
  }

  private needsDraw(i: number, slot: Slot) {
    if (!slot.visible) return false;
    const ppp = this.pixelPerPt(i);
    return !(slot.drawn && slot.drawn.gen === this.gen && Math.abs(slot.drawn.ppp - ppp) / ppp < 0.05);
  }

  /** Paint what needs it, the pages closest to the middle of the viewport first. One page per lock acquisition. */
  private async pass() {
    if (!this.renderer || !this.session) return;
    const gen = this.gen;
    const mid = this.scroller.scrollTop + this.scroller.clientHeight / 2;
    const dist = (slot: Slot) => Math.abs(slot.el.offsetTop + slot.el.offsetHeight / 2 - mid);
    this.evict(dist);
    const plan = this.slots.map((slot, i) => ({ i, slot })).filter(({ i, slot }) => this.needsDraw(i, slot)).sort((a, b) => dist(a.slot) - dist(b.slot));
    for (const { i } of plan) {
      if (this.dirty || this.isLive || this.destroyed || gen !== this.gen) return;
      await exclusive(() => this.drawOne(i, gen));
      await yieldToMain();
    }
    if (!this.dirty && !this.isLive && gen === this.gen && gen !== this.reportedGen) { this.reportedGen = gen; this.ev.onRendered(gen); }
  }

  /** Free the canvases of pages that left the render margin, keeping a bounded amount of the nearest ones for scrolling back. */
  private evict(dist: (s: Slot) => number) {
    const held = this.slots.filter((s) => s.canvas && !s.visible).sort((a, b) => dist(a) - dist(b));
    let total = 0;
    for (const s of held) {
      total += s.canvas!.width * s.canvas!.height;
      if (total <= KEEP_OFFSCREEN_PIXELS) continue;
      s.paint.replaceChildren();
      s.canvas = null; s.sem = null; s.semGen = -1; s.drawn = null;
    }
  }

  /** Rasterise one page (renderer lock held). The text layer is rebuilt only for a new document generation: a scale change reuses it. */
  private async drawOne(i: number, gen: number) {
    if (this.destroyed || !this.renderer || !this.session || gen !== this.gen) return;
    const slot = this.slots[i], size = this.sizes[i];
    if (!slot || !size || !this.needsDraw(i, slot)) return;
    const ppp = this.pixelPerPt(i);
    const reuse = slot.sem !== null && slot.semGen === gen;
    let canvas: HTMLCanvasElement, html: string;
    try {
      const res = await drawPage(this.renderer, this.session, i, ppp, size, !reuse);
      canvas = res.canvas;
      html = res.semantics;
    } catch (e) {
      this.ev.onError(e instanceof Error ? e.message : String(e));
      return;
    }
    if (this.destroyed || this.slots[i] !== slot || gen !== this.gen) return;
    canvas.className = "pv-canvas";
    if (reuse && slot.canvas && slot.canvas.parentNode === slot.paint) slot.canvas.replaceWith(canvas); // the text layer (and a selection in it) stays
    else {
      const sem = reuse ? slot.sem! : this.makeSem(html, size);
      slot.paint.replaceChildren(canvas, sem); // swap in one frame: no blank state between versions
      slot.sem = sem; slot.semGen = gen;
    }
    slot.canvas = canvas;
    slot.drawn = { gen, ppp };
  }

  /**
   * The text/link layer of a page. The renderer positions its spans with `calc(var(--data-text-width) * N)`; pinning that
   * unit to a constant makes the layer's box `SEM_UNIT` px per pt, and one `transform: scale()` on the box maps it to the
   * page's scale. A zoom therefore never restyles the (often thousands of) spans. The unit is 4 so the text keeps a
   * sensible font size even where browsers clamp tiny ones.
   */
  private makeSem(html: string, size: { w: number; h: number }): HTMLElement {
    const sem = buildSemantics(html);
    sem.style.width = `${size.w * SEM_UNIT}px`;
    sem.style.height = `${size.h * SEM_UNIT}px`;
    sem.style.transform = `scale(${this.scale / SEM_UNIT})`;
    return sem;
  }

  /* ---- pointer ---- */

  /** Document point (pt) under a client point; `nearest` also answers for the gaps, relative to the nearest page. */
  pointAt(clientX: number, clientY: number, nearest = false): DocPoint | null {
    // Page boxes from the layout offsets (one rect read, none per page); a live transform needs the real rects instead.
    const live = this.gesture !== null;
    const view = live ? null : this.scroller.getBoundingClientRect();
    const ox = view ? view.left - this.scroller.scrollLeft : 0, oy = view ? view.top - this.scroller.scrollTop : 0;
    let best: { i: number; d: number; left: number; top: number } | null = null;
    for (let i = 0; i < this.slots.length; i++) {
      const el = this.slots[i]!.el, size = this.sizes[i]!;
      let left: number, top: number, right: number, bottom: number;
      if (live) { const r = el.getBoundingClientRect(); ({ left, top, right, bottom } = r); }
      else { left = ox + el.offsetLeft; top = oy + el.offsetTop; right = left + size.w * this.scale; bottom = top + size.h * this.scale; }
      const dx = Math.max(left - clientX, 0, clientX - right), dy = Math.max(top - clientY, 0, clientY - bottom);
      const d = dx + dy;
      if (!best || d < best.d) best = { i, d, left, top };
      if (d === 0) break;
    }
    if (!best || (!nearest && best.d > 0)) return null;
    const k = live ? this.gesture!.live.r * this.scale : this.scale;
    return { page: best.i + 1, x: (clientX - best.left) / k, y: (clientY - best.top) / k };
  }

  private onClick = (e: MouseEvent) => {
    const target = e.target as HTMLElement;
    const a = target.closest<HTMLAnchorElement>("a.typst-content-link");
    if (e.metaKey || e.ctrlKey) {
      const at = this.pointAt(e.clientX, e.clientY);
      if (!at) return;
      e.preventDefault();
      const span = target.closest(".typst-content-text") ?? a?.closest(".typst-content-group")?.querySelector(".typst-content-text") ?? null;
      this.ev.onSourceJump({ ...at, text: span ? this.clickedText(span, e.clientX, e.clientY) : null });
      return;
    }
    if (!a) return;
    e.preventDefault();
    if (a.dataset.external) {
      const link = document.createElement("a");
      link.href = a.dataset.external; link.target = "_blank"; link.rel = "noopener noreferrer";
      link.click();
    } else if (a.dataset.page) {
      this.jumpTo(Number(a.dataset.page), Number(a.dataset.x), Number(a.dataset.y));
    }
  };

  /** The word under the pointer in a text span, with the rest of its rendered line as context. */
  private clickedText(span: Element, x: number, y: number) {
    const full = span.textContent ?? "";
    const r = span.getBoundingClientRect();
    let off = caretOffset(span, x, y) ?? Math.round(((x - r.left) / Math.max(1, r.width)) * full.length);
    off = Math.max(0, Math.min(full.length, off));
    const isWord = (c: string | undefined) => !!c && /[\p{L}\p{N}\p{M}'’]/u.test(c);
    let from = off, to = off;
    while (from > 0 && isWord(full[from - 1])) from--;
    while (to < full.length && isWord(full[to])) to++;
    if (from === to) { from = 0; to = full.length; }
    const line = [...(span.closest(".pv-sem")?.querySelectorAll(".typst-content-text") ?? [])]
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .filter((s) => Math.abs(s.r.top - r.top) < r.height * 0.5)
      .sort((p, q) => p.r.left - q.r.left);
    const i = line.findIndex((s) => s.el === span);
    const text = (list: typeof line) => list.map((s) => s.el.textContent ?? "").join(" ");
    return {
      word: full.slice(from, to),
      before: `${text(line.slice(0, Math.max(0, i)))} ${full.slice(0, from)}`,
      after: `${full.slice(to)} ${text(line.slice(i + 1))}`,
    };
  }

  private markUserInput = () => { this.lastUserInput = performance.now(); this.holdUntil = 0; }; // a manual scroll ends a restore's hold
  private onEnter = () => { this.hovering = true; };
  private onLeave = () => { this.hovering = false; };

  /** True while the user is driving the preview (recent manual scroll, or the pointer is over it). */
  get userIsBusy() { return this.hovering || performance.now() - this.lastUserInput < 2000; }

  /* ---- text index (fallback mapping) ---- */

  /** Searchable text (and vertical positions in pt) of one page, from the renderer's text layer, without drawing it. */
  private async pageText(i: number): Promise<PageText | null> {
    if (this.indexGen !== this.gen) { this.textIndex.clear(); this.indexGen = this.gen; }
    const hit = this.textIndex.get(i);
    if (hit) return hit;
    return exclusive(async () => {
      if (this.destroyed || !this.renderer || !this.session || !this.sizes[i]) return null;
      const c = document.createElement("canvas");
      c.width = 8; c.height = 12;
      const res = await this.renderer.renderCanvas({ renderSession: this.session, canvas: c.getContext("2d")!, pageOffset: i, pixelPerPt: 0.01, backgroundColor: "#ffffff", dataSelection: { body: false, semantics: true } });
      const tpl = document.createElement("template");
      tpl.innerHTML = res.htmlSemantics?.[0] ?? "";
      const spans: { text: string; x: number; y: number }[] = [];
      for (const el of tpl.content.querySelectorAll<HTMLElement>(".typst-content-text")) {
        const m = SPAN_POS.exec(el.getAttribute("style") ?? "");
        if (m) spans.push({ text: el.textContent ?? "", x: Number(m[1]), y: Number(m[2]) });
      }
      const out = buildPageText(spans);
      this.textIndex.set(i, out);
      return out;
    });
  }

  /**
   * Every rendered occurrence of a prose snippet (its first words, as whole words). Snippets shorter than
   * MIN_MATCH_CHARS are not searched at all: short text matches too many places to be trusted.
   */
  async findText(query: string): Promise<DocPoint[]> {
    const q = norm(query).split(" ").slice(0, 8).join(" ");
    if (q.length < MIN_MATCH_CHARS) return [];
    const out: DocPoint[] = [];
    for (let i = 0; i < this.sizes.length; i++) {
      const pt = await this.pageText(i);
      if (!pt) continue;
      for (let at = indexOfWord(pt.text, q); at >= 0; at = indexOfWord(pt.text, q, at + 1)) out.push({ page: i + 1, x: 0, y: yAt(pt, at) });
    }
    return out;
  }

  /* ---- programmatic scrolling + markers ---- */

  /** Bring a point (baseline y, pt) into a comfortable band (upper-middle) unless it is already well inside the view. */
  revealPoint(at: DocPoint, mark = true) {
    this.flushLive();
    const slot = this.slots[at.page - 1];
    if (!slot) return;
    const pos = slot.el.offsetTop + at.y * this.scale;
    const { scrollTop, clientHeight } = this.scroller;
    const rel = (pos - scrollTop) / clientHeight;
    if (rel < 0.12 || rel > 0.7) this.scroller.scrollTo({ top: Math.max(0, pos - clientHeight * 0.35), behavior: "smooth" });
    if (mark) this.markLine(at);
  }

  /** Briefly highlight the rendered line at a point: the text spans on that baseline when drawn, else a bar. */
  markLine(at: DocPoint) {
    const slot = this.slots[at.page - 1], size = this.sizes[at.page - 1];
    if (!slot || !size) return;
    const base = slot.el.getBoundingClientRect();
    let box: { x: number; y: number; w: number; h: number } | null = null;
    for (const el of slot.paint.querySelectorAll(".typst-content-text")) {
      const r = el.getBoundingClientRect();
      const top = (r.top - base.top) / this.scale, bottom = (r.bottom - base.top) / this.scale;
      if (at.y < top - 1 || at.y > bottom + 3 || r.width === 0) continue;
      const x = (r.left - base.left) / this.scale, w = r.width / this.scale;
      box = box ? { x: Math.min(box.x, x), y: Math.min(box.y, top), w: Math.max(box.x + box.w, x + w) - Math.min(box.x, x), h: Math.max(box.y + box.h, bottom) - Math.min(box.y, top) } : { x, y: top, w, h: bottom - top };
    }
    box ??= { x: Math.max(0, at.x - 2), y: at.y - 10, w: Math.max(40, size.w - at.x * 2), h: 13 };
    const m = document.createElement("div");
    m.className = "pv-follow";
    const pct = (v: number, of: number) => `${(v / of) * 100}%`;
    Object.assign(m.style, { left: pct(box.x - 2, size.w), top: pct(box.y - 1.5, size.h), width: pct(box.w + 4, size.w), height: pct(box.h + 3, size.h) });
    slot.el.append(m);
    window.setTimeout(() => m.remove(), 1500);
  }

  /** Smooth-scroll to a point on a page (in pt) and pulse the target. Remembers where we came from. */
  jumpTo(page: number, xPt: number, yPt: number) {
    this.flushLive();
    const slot = this.slots[page - 1];
    const size = this.sizes[page - 1];
    if (!slot || !size) return; // the link belongs to a render that is no longer displayed
    this.backStack.push(this.scroller.scrollTop);
    this.ev.onBack(this.backStack.length);
    const top = slot.el.offsetTop + yPt * this.scale - this.scroller.clientHeight * 0.3;
    this.scroller.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
    const ring = document.createElement("div");
    ring.className = "pv-target";
    ring.style.left = `${Math.max(0, xPt * this.scale - 8)}px`;
    ring.style.top = `${Math.max(0, yPt * this.scale - 6)}px`;
    slot.el.append(ring);
    window.setTimeout(() => ring.remove(), 1800);
  }

  back() {
    const top = this.backStack.pop();
    this.ev.onBack(this.backStack.length);
    if (top != null) this.scroller.scrollTo({ top, behavior: "smooth" });
  }

  /* ---- synced scroll ---- */

  /** A rendered text line near the top of the viewport (for scroll sync), with where it sits in the viewport (0..1). */
  topAnchor(): { at: DocPoint; frac: number } | null {
    this.flushLive();
    const view = this.scroller.getBoundingClientRect();
    const band = view.top + view.height * 0.08;
    for (const slot of this.slots) {
      const r = slot.el.getBoundingClientRect();
      if (r.bottom < band || r.top > view.bottom) continue;
      let best: DOMRect | null = null;
      for (const el of slot.paint.querySelectorAll(".typst-content-text")) {
        const s = el.getBoundingClientRect();
        if (s.top >= band && s.width > 0 && (!best || s.top < best.top)) best = s;
      }
      if (!best) continue;
      const i = this.slots.indexOf(slot);
      return { at: { page: i + 1, x: (best.left + Math.min(best.width / 2, 12) - r.left) / this.scale, y: (best.top + best.height / 2 - r.top) / this.scale }, frac: (best.top - view.top) / view.height };
    }
    return null;
  }

  /** Scroll (instantly) so that a document point sits at `frac` of the viewport height. */
  scrollToPoint(at: DocPoint, frac: number) {
    this.flushLive();
    const slot = this.slots[at.page - 1];
    if (!slot) return;
    this.scroller.scrollTo({ top: Math.max(0, slot.el.offsetTop + at.y * this.scale - this.scroller.clientHeight * frac), behavior: "instant" });
  }

  private onScroll = () => {
    // a real scroll mid-gesture (the transform assumes a fixed scroll position): land the gesture first
    const g = this.gesture;
    if (g && (this.scroller.scrollTop !== g.scroll0.y || this.scroller.scrollLeft !== g.scroll0.x)) this.commitGesture();
    const mid = this.scroller.scrollTop + this.scroller.clientHeight * 0.35;
    let cur = 1;
    for (let i = 0; i < this.slots.length; i++) if (this.slots[i]!.el.offsetTop - PAD <= mid) cur = i + 1;
    if (cur !== this.current) { this.current = cur; this.ev.onPage(cur); }
    if (performance.now() - this.lastUserInput < 400) this.ev.onUserScroll();
  };
}
