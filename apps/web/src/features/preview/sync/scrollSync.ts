import { EditorView } from "@codemirror/view";
import { editorBridge } from "~/features/editor/bridge";
import type { PageView } from "../pageView";
import type { ProbeResult } from "../engine";
import { caretInText } from "../sourceCursor";
import { pointsFor, sourceAt } from "../mapping/lspJump";
import { pickTarget } from "../mapping/regions";
import { regionContext } from "../mapping/follow";
import { fileKind } from "~/features/notes/kind";

const THROTTLE_MS = 120;
/** After one side scrolled the other, ignore that other side's scroll events for this long (no feedback loops). */
const ECHO_MS = 350;

/**
 * Synced scrolling between the editor and the preview (opt-in). Anchor-based: the first text line at the top of one
 * side is mapped exactly (Typst's mapping through the language server) and the other side is scrolled so the same
 * text sits at the same height. Without the language server it falls back to proportional scrolling.
 */
export class ScrollSync {
  private editorEl: HTMLElement | null = null;
  private quietEditorUntil = 0;
  private quietPreviewUntil = 0;
  private timers = { editor: 0, preview: 0 };
  private busy = { editor: false, preview: false };
  private poll = 0;

  constructor(private pv: PageView, private scroller: HTMLElement, private probe: () => Promise<ProbeResult | null>) {
    // the editor view changes with the active tab: re-attach when it does
    this.poll = window.setInterval(() => this.attach(), 500);
    this.attach();
  }

  private attach() {
    const el = editorBridge.view?.scrollDOM ?? null;
    if (el === this.editorEl) return;
    this.editorEl?.removeEventListener("scroll", this.onEditorScroll);
    this.editorEl = el;
    el?.addEventListener("scroll", this.onEditorScroll, { passive: true });
  }

  /** The preview's own (user) scroll. */
  previewScrolled() {
    if (performance.now() < this.quietPreviewUntil) return;
    this.throttle("preview", () => this.previewToEditor());
  }

  private onEditorScroll = () => {
    if (performance.now() < this.quietEditorUntil || this.pv.holding) return;
    this.throttle("editor", () => this.editorToPreview());
  };

  private throttle(side: "editor" | "preview", fn: () => Promise<void>) {
    if (this.timers[side]) return;
    this.timers[side] = window.setTimeout(async () => {
      this.timers[side] = 0;
      if (this.busy[side] || this.pv.holding) return;
      this.busy[side] = true;
      try { await fn(); } finally { this.busy[side] = false; }
    }, THROTTLE_MS);
  }

  private async editorToPreview() {
    const view = editorBridge.view, path = editorBridge.path;
    if (!view || !path || fileKind(path) !== "typst") return; // notes and data files have no place in the Typst document
    const top = view.scrollDOM.scrollTop, height = view.scrollDOM.clientHeight;
    const first = view.lineBlockAtHeight(top - view.documentPadding.top);
    const doc = view.state.doc;
    // first line at/after the top edge whose text renders somewhere
    for (let n = doc.lineAt(first.from).number, tries = 0; n <= doc.lines && tries < 40; n++, tries++) {
      const line = doc.line(n);
      const lead = line.text.length - line.text.trimStart().length;
      if (!line.text.trim() || !caretInText(view.state, line.from + lead + 1)) continue;
      const points = await pointsFor({ path, line: n - 1, character: lead + 1 });
      if (points === undefined) break; // no language server: proportional
      if (!points.length) continue;
      const target = pickTarget(points, regionContext(this.pv.pageSizes, await this.probe(), false), { exact: true, last: null, currentPage: this.pv.currentPage });
      if (!target) continue;
      const frac = Math.max(0, (view.lineBlockAt(line.from).top + view.documentPadding.top - top) / Math.max(1, height));
      this.quietPreviewUntil = performance.now() + ECHO_MS;
      this.pv.scrollToPoint({ ...target, y: target.y - 9 }, frac); // y is the baseline: align the line's top
      return;
    }
    const ratio = top / Math.max(1, view.scrollDOM.scrollHeight - height);
    this.quietPreviewUntil = performance.now() + ECHO_MS;
    this.scroller.scrollTo({ top: ratio * (this.scroller.scrollHeight - this.scroller.clientHeight), behavior: "instant" });
  }

  private async previewToEditor() {
    const view = editorBridge.view, path = editorBridge.path;
    if (!view || !path || fileKind(path) !== "typst") return;
    const anchor = this.pv.topAnchor();
    const hit = anchor ? await sourceAt(anchor.at) : undefined;
    if (hit && anchor) {
      if (hit.path !== path) return; // that part of the document lives in another file
      const doc = view.state.doc, ln = doc.line(Math.min(doc.lines, hit.line + 1));
      const pos = Math.min(ln.to, ln.from + hit.character);
      this.quietEditorUntil = performance.now() + ECHO_MS;
      view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: "start", yMargin: anchor.frac * view.scrollDOM.clientHeight }) });
      return;
    }
    if (hit === null) return; // mapped, but nothing under the anchor: keep still
    const ratio = this.scroller.scrollTop / Math.max(1, this.scroller.scrollHeight - this.scroller.clientHeight);
    this.quietEditorUntil = performance.now() + ECHO_MS;
    view.scrollDOM.scrollTo({ top: ratio * (view.scrollDOM.scrollHeight - view.scrollDOM.clientHeight), behavior: "instant" });
  }

  destroy() {
    window.clearInterval(this.poll);
    window.clearTimeout(this.timers.editor);
    window.clearTimeout(this.timers.preview);
    this.editorEl?.removeEventListener("scroll", this.onEditorScroll);
  }
}
