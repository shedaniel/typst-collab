import { useUi } from "~/lib/uiStore";
import type { PageView } from "../pageView";
import type { ProbeResult } from "../engine";
import { resolveMargins } from "../overlays/geometry";
import { useSourceCursor } from "../sourceCursor";
import { pointsFor, type DocPoint } from "./lspJump";
import { pickTarget, sameTarget, type RegionContext } from "./regions";

/** Page boxes (with margins when known) and repeated-text regions of the rendered document. */
export function regionContext(sizes: readonly { w: number; h: number }[], probe: ProbeResult | null, inFootnote: boolean): RegionContext {
  const geo = probe?.pages ?? null;
  return {
    pages: sizes.map((s, i) => { const g = geo?.find((p) => p.p === i + 1); return { ...s, margins: g ? resolveMargins(g, s.w, s.h) : null }; }),
    regions: probe?.regions ?? null,
    inFootnote,
  };
}

/**
 * Editor caret -> preview, strictly. Moves the preview only to a positively identified rendered spot of the caret's
 * text: Typst's own mapping when the language server is connected, otherwise a unique (or nearest-to-last, nearby)
 * whole-word match of the caret line's prose. Outline/TOC, headers/footers, footnotes and bibliographies are never
 * targets; an unchanged target never re-scrolls (so a manual scroll is not undone by typing on the same line).
 */
export class CursorFollow {
  private last: DocPoint | null = null;
  private seq = 0;

  constructor(private pv: PageView, private probe: () => Promise<ProbeResult | null>) {}

  async run(): Promise<void> {
    const cur = useSourceCursor.getState();
    if (!useUi.getState().followCursor || !cur.active || !cur.path || this.pv.userIsBusy || this.pv.holding) return;
    const seq = ++this.seq;
    let exact = true;
    let points = await pointsFor({ path: cur.path, line: cur.line, character: cur.character });
    if (points?.length === 0 && cur.proseCharacter !== cur.character) points = await pointsFor({ path: cur.path, line: cur.line, character: cur.proseCharacter + 1 });
    if (points === undefined) { exact = false; points = await this.pv.findText(cur.query); }
    if (seq !== this.seq || !points.length) return;
    const ctx = regionContext(this.pv.pageSizes, await this.probe(), cur.inFootnote);
    if (seq !== this.seq) return;
    const target = pickTarget(points, ctx, { exact, last: this.last, currentPage: this.pv.currentPage });
    if (!target || sameTarget(target, this.last)) return;
    this.last = target;
    if (!this.pv.userIsBusy && !this.pv.holding) this.pv.revealPoint(target, true);
  }
}
