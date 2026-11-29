import { createTypstRenderer, type RenderSession, type TypstRenderer } from "@myriaddreamin/typst.ts";
import rendererWasm from "@myriaddreamin/typst-ts-renderer/wasm?url";

/*
 * The renderer wasm is a process-wide singleton: initialising it again (a second page view, StrictMode, switching
 * project) swaps the instance under every live session and corrupts them. So there is ONE renderer, created once,
 * and every call into it from every page view goes through one FIFO lock.
 */
let sharedRenderer: Promise<TypstRenderer> | null = null;
const getRenderer = () => (sharedRenderer ??= (async () => {
  const r = createTypstRenderer();
  await r.init({ getModule: () => rendererWasm });
  return r;
})());
let lock: Promise<unknown> = Promise.resolve();
const exclusive = <T>(fn: () => Promise<T> | T): Promise<T> => {
  const run = lock.then(fn, fn);
  lock = run.catch(() => undefined);
  return run;
};

/** CSS px per Typst point at 100% zoom (96 dpi / 72 pt). */
export const CSS_PER_PT = 96 / 72;
const MAX_CANVAS_SIDE = 8192;
const PAD = 28;

interface Slot {
  el: HTMLDivElement;
  /** document generation + scale the current canvas was drawn at */
  drawn: { gen: number; ppp: number } | null;
  visible: boolean;
}

const SAFE_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
const LOCATION = /handleTypstLocation\(this,\s*(\d+),\s*([\d.]+),\s*([\d.]+)\)/;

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
  return layer;
}

interface PageText { text: string; spans: { start: number; y: number }[] }
const norm = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export interface PageViewEvents {
  onPages(count: number): void;
  onPage(current: number): void;
  onError(message: string): void;
  /** Cmd/Ctrl-click on rendered text: the text under the pointer. */
  onSourceJump(text: string): void;
  onBack(depth: number): void;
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
  private gen = 0;
  private scale = CSS_PER_PT;
  private zoom: ZoomSetting = "fit";
  private spread = false;
  private io: IntersectionObserver;
  private ro: ResizeObserver;
  private raf = 0;
  private zoomTimer = 0;
  private destroyed = false;
  private ready: Promise<void>;
  private current = 1;
  private backStack: number[] = [];
  private textIndex = new Map<number, PageText>();
  private indexGen = -1;
  private lastUserScroll = 0;
  private hovering = false;

  constructor(private scroller: HTMLElement, private pagesEl: HTMLElement, private ev: PageViewEvents) {
    this.io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const slot = this.slots.find((s) => s.el === e.target);
        if (slot) slot.visible = e.isIntersecting;
      }
      this.scheduleRender();
    }, { root: scroller, rootMargin: "900px 0px" });
    this.ro = new ResizeObserver(() => { if (this.zoom !== "fit" && this.zoom !== "page") return; this.applyZoom(); });
    this.ro.observe(scroller);
    scroller.addEventListener("scroll", this.onScroll, { passive: true });
    pagesEl.addEventListener("click", this.onClick);
    for (const ev of ["wheel", "touchmove", "pointerdown", "keydown"]) scroller.addEventListener(ev, this.markUserScroll, { passive: true });
    scroller.addEventListener("pointerenter", () => { this.hovering = true; });
    scroller.addEventListener("pointerleave", () => { this.hovering = false; });
    this.ready = this.boot();
  }

  private async boot() {
    const r = await getRenderer();
    if (this.destroyed) return;
    this.renderer = r;
    await new Promise<void>((resolve) => {
      void r.runWithSession(async (session) => {
        this.session = session;
        resolve();
        if (this.destroyed) return;
        await new Promise<void>((release) => { this.releaseSession = release; });
      });
    });
  }

  /** Apply a compiler artifact. "reset" replaces the document, "merge" patches it incrementally. */
  update(data: Uint8Array, action: "reset" | "merge"): Promise<void> {
    return exclusive(async () => {
      await this.ready;
      if (this.destroyed || !this.renderer || !this.session) return;
      try {
        this.renderer.manipulateData({ renderSession: this.session, action, data });
        const infos = this.renderer.retrievePagesInfoFromSession(this.session);
        this.sizes = infos.map((p) => ({ w: p.width, h: p.height }));
        this.gen++;
        this.layout();
        this.ev.onPages(this.sizes.length);
        await this.drawVisible();
      } catch (e) {
        console.error("[preview] update failed", e);
        this.ev.onError(e instanceof Error ? e.message : String(e));
      }
    });
  }

  setZoom(zoom: ZoomSetting) {
    this.zoom = zoom;
    this.applyZoom();
  }

  setSpread(spread: boolean) {
    this.spread = spread;
    this.pagesEl.classList.toggle("is-spread", spread);
    this.applyZoom();
  }

  get zoomPercent() { return this.sizes.length ? Math.round((this.scale / CSS_PER_PT) * 100) : 100; }
  get pageCount() { return this.sizes.length; }

  goToPage(n: number) {
    const slot = this.slots[Math.max(0, Math.min(this.slots.length - 1, n - 1))];
    if (slot) this.scroller.scrollTo({ top: slot.el.offsetTop - PAD / 2, behavior: "smooth" });
  }

  /** Rasterise one page at a high resolution for PNG export. */
  async renderPng(page: number, pixelPerPt = 3): Promise<Blob | null> {
    await this.ready;
    const canvas = await exclusive(async () => {
      if (this.destroyed || !this.renderer || !this.session || !this.sizes[page - 1]) return null;
      const { w, h } = this.sizes[page - 1]!;
      const c = document.createElement("canvas");
      c.width = Math.ceil(w * pixelPerPt);
      c.height = Math.ceil(h * pixelPerPt);
      await this.renderer.renderCanvas({ renderSession: this.session, canvas: c.getContext("2d")!, pageOffset: page - 1, pixelPerPt, backgroundColor: "#ffffff", dataSelection: { body: true } });
      return c;
    });
    return canvas ? new Promise((res) => canvas.toBlob(res, "image/png")) : null;
  }

  get currentPage() { return this.current; }

  destroy() {
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
    window.clearTimeout(this.zoomTimer);
    this.io.disconnect();
    this.ro.disconnect();
    this.scroller.removeEventListener("scroll", this.onScroll);
    this.pagesEl.removeEventListener("click", this.onClick);
    for (const ev of ["wheel", "touchmove", "pointerdown", "keydown"]) this.scroller.removeEventListener(ev, this.markUserScroll);
    this.pagesEl.replaceChildren();
    // free the session only once every queued render against the shared renderer has finished
    void exclusive(() => { this.session = null; this.releaseSession?.(); });
  }

  /* ---- layout ---- */

  private layout() {
    // grow/shrink slot list to the page count
    while (this.slots.length < this.sizes.length) {
      const el = document.createElement("div");
      el.className = "pv-page";
      el.dataset.page = String(this.slots.length + 1);
      const slot: Slot = { el, drawn: null, visible: false };
      this.slots.push(slot);
      this.pagesEl.append(el);
      this.io.observe(el);
    }
    while (this.slots.length > this.sizes.length) {
      const s = this.slots.pop()!;
      this.io.unobserve(s.el);
      s.el.remove();
    }
    this.applyScale();
  }

  private targetScale(): number {
    if (typeof this.zoom === "number") return this.zoom * CSS_PER_PT;
    const maxW = Math.max(1, ...this.sizes.map((s) => s.w));
    const maxH = Math.max(1, ...this.sizes.map((s) => s.h));
    const cols = this.spread ? 2 : 1;
    const byWidth = (this.scroller.clientWidth - PAD * 2 - (cols - 1) * PAD) / (maxW * cols);
    if (this.zoom === "fit") return Math.max(0.2, byWidth);
    return Math.max(0.2, Math.min(byWidth, (this.scroller.clientHeight - PAD * 2) / maxH));
  }

  /** Scroll so page `n` is at the top; used by keyboard navigation. */
  get pageSlots() { return this.slots.length; }

  private applyZoom() {
    const prev = this.scale;
    const ratio = this.scroller.scrollHeight ? this.scroller.scrollTop / this.scroller.scrollHeight : 0;
    this.scale = this.targetScale();
    if (this.scale === prev && this.sizes.length === this.slots.length) return;
    this.applyScale();
    this.scroller.scrollTo({ top: ratio * this.scroller.scrollHeight, behavior: "instant" });
    window.clearTimeout(this.zoomTimer);
    this.zoomTimer = window.setTimeout(() => this.scheduleRender(), 140);
  }

  private applyScale() {
    this.scale = this.targetScale();
    this.sizes.forEach((s, i) => {
      const el = this.slots[i]?.el;
      if (!el) return;
      el.style.setProperty("--data-text-width", `${this.scale}px`);
      el.style.setProperty("--data-text-height", `${this.scale}px`);
      el.style.width = `${s.w * this.scale}px`;
      el.style.height = `${s.h * this.scale}px`;
    });
    this.ev.onPages(this.sizes.length);
  }

  /* ---- drawing ---- */

  private scheduleRender() {
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(() => { void exclusive(() => this.drawVisible()); });
  }

  private pixelPerPt(i: number) {
    const s = this.sizes[i]!;
    const want = this.scale * Math.min(window.devicePixelRatio || 1, 3);
    return Math.min(want, MAX_CANVAS_SIDE / Math.max(s.w, s.h));
  }

  private async drawVisible() {
    if (this.destroyed || !this.renderer || !this.session) return;
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i]!;
      if (!slot.visible) continue;
      const ppp = this.pixelPerPt(i);
      if (slot.drawn && slot.drawn.gen === this.gen && Math.abs(slot.drawn.ppp - ppp) / ppp < 0.05) continue;
      const { w, h } = this.sizes[i]!;
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(w * ppp);
      canvas.height = Math.ceil(h * ppp);
      canvas.className = "pv-canvas";
      let sem: HTMLElement;
      try {
        const res = await this.renderer.renderCanvas({ renderSession: this.session, canvas: canvas.getContext("2d")!, pageOffset: i, pixelPerPt: ppp, backgroundColor: "#ffffff", dataSelection: { body: true, semantics: true } });
        sem = buildSemantics(res.htmlSemantics?.[0] ?? "");
      } catch (e) {
        this.ev.onError(e instanceof Error ? e.message : String(e));
        continue;
      }
      if (this.destroyed || this.slots[i] !== slot) return;
      slot.el.replaceChildren(canvas, sem); // swap in one frame: no blank state between versions
      slot.drawn = { gen: this.gen, ppp };
    }
  }

  private onClick = (e: MouseEvent) => {
    const target = e.target as HTMLElement;
    const a = target.closest<HTMLAnchorElement>("a.typst-content-link");
    if (e.metaKey || e.ctrlKey) {
      const span = target.closest(".typst-content-text") ?? a?.closest(".typst-content-group")?.querySelector(".typst-content-text");
      if (span?.textContent?.trim()) { e.preventDefault(); this.ev.onSourceJump(span.textContent.trim()); }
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

  private markUserScroll = () => { this.lastUserScroll = performance.now(); };

  /** True while the user is driving the preview (recent manual scroll, or the pointer is over it). */
  get userIsBusy() { return this.hovering || performance.now() - this.lastUserScroll < 2000; }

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
      const spans: { start: number; y: number; t: string; x: number }[] = [];
      for (const el of tpl.content.querySelectorAll<HTMLElement>(".typst-content-text")) {
        const m = /left:\s*calc\(var\(--data-text-width\)\s*\*\s*([\d.]+)\).*?top:\s*calc\(var\(--data-text-height\)\s*\*\s*([\d.]+)\)/.exec(el.getAttribute("style") ?? "");
        if (m) spans.push({ start: 0, y: Number(m[2]), x: Number(m[1]), t: norm(el.textContent ?? "") });
      }
      spans.sort((a, b) => a.y - b.y || a.x - b.x);
      let text = "";
      const out: PageText = { text: "", spans: [] };
      for (const sp of spans) { if (!sp.t) continue; sp.start = text.length; text += sp.t + " "; out.spans.push({ start: sp.start, y: sp.y }); }
      out.text = text;
      this.textIndex.set(i, out);
      return out;
    });
  }

  /** Find where a source snippet is on the rendered pages: nearest-to-hint match of its normalised words. */
  async locate(query: string, hintRatio: number): Promise<{ page: number; y: number; exact: boolean } | null> {
    const q = norm(query);
    const n = this.sizes.length;
    if (!n) return null;
    const hint = Math.min(n - 1, Math.max(0, Math.round(hintRatio * (n - 1))));
    if (q.length >= 3) {
      const tries = [q.split(" ").slice(0, 7).join(" "), q.split(" ").slice(0, 3).join(" ")];
      const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => Math.abs(a - hint) - Math.abs(b - hint));
      for (const needle of tries) {
        if (needle.length < 3) continue;
        for (const i of order) {
          const pt = await this.pageText(i);
          const at = pt ? pt.text.indexOf(needle) : -1;
          if (pt && at >= 0) { let y = pt.spans[0]?.y ?? 0; for (const sp of pt.spans) { if (sp.start <= at) y = sp.y; else break; } return { page: i + 1, y, exact: true }; }
        }
      }
    }
    return { page: hint + 1, y: this.sizes[hint]!.h * 0.3, exact: false };
  }

  /** Bring a point into a comfortable band (upper-middle) unless it is already well inside the view. */
  revealPoint(page: number, yPt: number, mark = true) {
    const slot = this.slots[page - 1];
    if (!slot) return;
    const pos = slot.el.offsetTop + yPt * this.scale;
    const { scrollTop, clientHeight } = this.scroller;
    const rel = (pos - scrollTop) / clientHeight;
    if (rel < 0.12 || rel > 0.7) this.scroller.scrollTo({ top: Math.max(0, pos - clientHeight * 0.35), behavior: "smooth" });
    if (mark) {
      const m = document.createElement("div");
      m.className = "pv-follow";
      m.style.top = `${Math.max(0, yPt * this.scale - 2)}px`;
      slot.el.append(m);
      window.setTimeout(() => m.remove(), 1400);
    }
  }

  /** Smooth-scroll to a point on a page (in pt) and pulse the target. Remembers where we came from. */
  jumpTo(page: number, xPt: number, yPt: number) {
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

  private onScroll = () => {
    const mid = this.scroller.scrollTop + this.scroller.clientHeight * 0.35;
    let cur = 1;
    for (let i = 0; i < this.slots.length; i++) if (this.slots[i]!.el.offsetTop - PAD <= mid) cur = i + 1;
    if (cur !== this.current) { this.current = cur; this.ev.onPage(cur); }
  };
}
