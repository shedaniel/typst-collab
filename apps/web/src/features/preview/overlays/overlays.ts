import type { PageView } from "../pageView";
import type { DocPoint } from "../mapping/lspJump";
import type { RulerUnit } from "../tools";
import type { Margins } from "./geometry";
import { baselineGrid, PT_PER, rulerTicks } from "./ruler";

export interface OverlayState {
  margins: boolean;
  bleed: boolean;
  baseline: boolean;
  ruler: boolean;
  unit: RulerUnit;
  /** effective margins per page (null while unknown) */
  geometry: (Margins | null)[] | null;
}

/** Standard print bleed: 3 mm outside the trim. The SVG reserves a little more so the bleed line is never clipped. */
const BLEED = 3 * PT_PER.mm;
const OUT = 10;
const f = (n: number) => Math.round(n * 100) / 100;

/**
 * Guides drawn into each page's overlay layer as one SVG in page coordinates (pt), so they scale with the page box and
 * stay aligned through zoom, spread, resize and re-renders without any layout of their own. Only ruler ticks depend
 * on the zoom; pages are rebuilt only when what they show changes.
 */
export class PageOverlays {
  private keys = new Map<number, string>();
  private cross: HTMLDivElement | null = null;

  constructor(private pv: PageView) {}

  render(s: OverlayState) {
    const on = s.margins || s.bleed || s.baseline || s.ruler;
    const sizes = this.pv.pageSizes, scale = this.pv.pxPerPt;
    for (let i = 0; i < sizes.length; i++) {
      const ov = this.pv.overlayOf(i + 1);
      if (!ov) continue;
      const size = sizes[i]!, m = s.geometry?.[i] ?? null;
      const tickStep = s.ruler ? rulerTicks(size.w, s.unit, scale)[1]?.at ?? 0 : 0;
      const key = on ? JSON.stringify([s.margins, s.bleed, s.baseline, s.ruler, s.unit, size, m, tickStep, s.ruler ? Math.round(scale * 20) : 0]) : "";
      if (this.keys.get(i) === key) continue;
      this.keys.set(i, key);
      ov.querySelector(".pv-guides")?.remove();
      if (on) ov.insertAdjacentHTML("afterbegin", this.svg(s, size, m, scale));
    }
    for (const k of [...this.keys.keys()]) if (k >= sizes.length) this.keys.delete(k);
    if (!s.ruler) this.setCursor(null);
  }

  private svg(s: OverlayState, { w, h }: { w: number; h: number }, m: Margins | null, scale: number): string {
    const parts: string[] = [];
    if (s.bleed) parts.push(`<rect class="g-bleed" x="${f(-BLEED)}" y="${f(-BLEED)}" width="${f(w + 2 * BLEED)}" height="${f(h + 2 * BLEED)}"/>`);
    if (s.margins) {
      parts.push(`<rect class="g-page" x="0" y="0" width="${f(w)}" height="${f(h)}"/>`);
      if (m) {
        parts.push(`<path class="g-margin" d="M${f(m.left)} 0V${f(h)}M${f(w - m.right)} 0V${f(h)}M0 ${f(m.top)}H${f(w)}M0 ${f(h - m.bottom)}H${f(w)}"/>`);
        parts.push(`<rect class="g-body" x="${f(m.left)}" y="${f(m.top)}" width="${f(Math.max(0, w - m.left - m.right))}" height="${f(Math.max(0, h - m.top - m.bottom))}"/>`);
      }
    }
    if (s.baseline) {
      const x0 = m ? m.left : 0, x1 = m ? w - m.right : w, top = m ? m.top : 0, bottom = m ? h - m.bottom : h;
      const ys = baselineGrid(bottom - top).map((y) => y + top);
      parts.push(`<path class="g-base" d="${ys.map((y) => `M${f(x0)} ${f(y)}H${f(x1)}`).join("")}"/>`);
    }
    if (s.ruler) {
      const px = (n: number) => n / scale; // screen px in page units
      const edge = (len: number, horizontal: boolean) => {
        let d = "", labels = "";
        for (const t of rulerTicks(len, s.unit, scale)) {
          const l = px(t.major ? 9 : 4);
          d += horizontal ? `M${f(t.at)} 0v${f(l)}` : `M0 ${f(t.at)}h${f(l)}`;
          if (t.label) labels += horizontal ? `<text x="${f(t.at + px(2))}" y="${f(px(17))}">${t.label}</text>` : `<text x="${f(px(11))}" y="${f(t.at + px(3.5))}">${t.label}</text>`;
        }
        return `<path class="g-tick" d="${d}"/>${labels}`;
      };
      parts.push(`<rect class="g-rule" x="0" y="0" width="${f(w)}" height="${f(px(20))}"/><rect class="g-rule" x="0" y="0" width="${f(px(20))}" height="${f(h)}"/>`);
      parts.push(`<g class="g-ruler" style="font-size:${f(px(9))}px">${edge(w, true)}${edge(h, false)}</g>`);
    }
    return `<svg class="pv-guides" viewBox="${f(-OUT)} ${f(-OUT)} ${f(w + 2 * OUT)} ${f(h + 2 * OUT)}" preserveAspectRatio="none" style="--out:${OUT}">${parts.join("")}</svg>`;
  }

  /** Crosshair at the pointer (ruler mode); null hides it. */
  setCursor(at: DocPoint | null) {
    const size = at ? this.pv.pageSizes[at.page - 1] : null;
    const ov = at ? this.pv.overlayOf(at.page) : null;
    if (!at || !size || !ov) { this.cross?.remove(); this.cross = null; return; }
    if (!this.cross) { this.cross = document.createElement("div"); this.cross.className = "pv-cross"; this.cross.innerHTML = "<i></i><b></b>"; }
    if (this.cross.parentElement !== ov) ov.append(this.cross);
    this.cross.style.setProperty("--cx", `${(at.x / size.w) * 100}%`);
    this.cross.style.setProperty("--cy", `${(at.y / size.h) * 100}%`);
  }

  clear() {
    this.keys.clear();
    this.setCursor(null);
  }
}
