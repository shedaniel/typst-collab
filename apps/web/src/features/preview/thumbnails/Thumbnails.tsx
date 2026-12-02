import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PageView } from "../pageView";
import { usePreview } from "../store";
import { thumbLayout, visibleRange } from "./layout";
import "./thumbnails.css";

const WIDTH = 92;
const GAP = 12;
const LABEL = 18;
/** Wait for edits to settle before re-rasterising thumbnails: they lag the live view a little, by design. */
const REFRESH_MS = 450;
/** The current page must stay put this long before the strip follows it. */
const FOLLOW_MS = 120;
/** How long a clicked thumbnail's jump may take before the strip follows the page again regardless. */
const JUMP_MS = 1800;

/**
 * Page thumbnail strip. Virtualised: only items near the viewport exist; each is a small canvas rendered through
 * the shared renderer at thumbnail resolution, cached per page and refreshed after edits settle.
 */
export function Thumbnails({ view, onGo }: { view: PageView; onGo(page: number): void }) {
  const box = useRef<HTMLDivElement>(null);
  const pages = usePreview((s) => s.pages);
  const gen = usePreview((s) => s.gen);
  const current = usePreview((s) => s.page);
  const [scroll, setScroll] = useState({ top: 0, height: 600 });
  // page sizes only change with a new generation or page count
  const sizes = useMemo(() => [...view.pageSizes], [view, gen, pages]); // eslint-disable-line react-hooks/exhaustive-deps
  const layout = useMemo(() => thumbLayout(sizes, WIDTH, GAP, LABEL), [sizes]);
  const [a, b] = visibleRange(layout, scroll.top, scroll.height, 400);
  const cache = useRef(new Map<number, { gen: number; canvas: HTMLCanvasElement }>());
  const [settledGen, setSettledGen] = useState(gen);

  useEffect(() => { const t = window.setTimeout(() => setSettledGen(gen), REFRESH_MS); return () => window.clearTimeout(t); }, [gen]);
  useEffect(() => () => cache.current.clear(), [view]);

  useLayoutEffect(() => {
    const el = box.current!;
    const measure = () => setScroll({ top: el.scrollTop, height: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    el.addEventListener("scroll", measure, { passive: true });
    return () => { ro.disconnect(); el.removeEventListener("scroll", measure); };
  }, []);

  // Keep the current page's thumbnail in view, but only when it is out of view, instantly, and once the page has stopped changing.
  // A jump (thumbnail click, Home/End, a link) scrolls the preview smoothly through every page in between, and following each of
  // those with its own smooth scroll made the strip fight itself. A click's own target is on screen already: while its jump runs
  // the strip is left alone.
  const jump = useRef<{ page: number; until: number } | null>(null);
  useEffect(() => {
    let t = 0;
    const follow = () => {
      const j = jump.current;
      if (j && performance.now() < j.until && current !== j.page) { t = window.setTimeout(follow, FOLLOW_MS); return; } // still travelling to the clicked page
      jump.current = null;
      const el = box.current, i = current - 1;
      if (!el || layout.tops[i] === undefined) return;
      const top = layout.tops[i]!, bottom = top + layout.heights[i]!;
      if (top < el.scrollTop + GAP) el.scrollTo({ top: Math.max(0, top - GAP), behavior: "instant" });
      else if (bottom > el.scrollTop + el.clientHeight - GAP) el.scrollTo({ top: bottom + GAP - el.clientHeight, behavior: "instant" });
    };
    t = window.setTimeout(follow, FOLLOW_MS);
    return () => window.clearTimeout(t);
  }, [current, layout]);

  const items = [];
  for (let i = a; i <= b; i++) {
    items.push(
      <button
        key={i} type="button" className={`pvt__item${i + 1 === current ? " is-current" : ""}`} style={{ top: layout.tops[i], height: layout.heights[i] }}
        aria-label={`Page ${i + 1}`} aria-current={i + 1 === current ? "page" : undefined} onClick={() => { jump.current = { page: i + 1, until: performance.now() + JUMP_MS }; onGo(i + 1); }}
      >
        <ThumbCanvas view={view} page={i + 1} gen={settledGen} size={sizes[i]!} cache={cache.current} />
        <span className="pvt__num tnum">{i + 1}</span>
      </button>,
    );
  }

  return (
    <nav ref={box} className="pvt" aria-label="Page thumbnails">
      <div className="pvt__track" style={{ height: layout.total }}>{items}</div>
    </nav>
  );
}

function ThumbCanvas({ view, page, gen, size, cache }: { view: PageView; page: number; gen: number; size: { w: number; h: number }; cache: Map<number, { gen: number; canvas: HTMLCanvasElement }> }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let alive = true;
    const show = (c: HTMLCanvasElement) => { if (alive && host.current && c.parentElement !== host.current) host.current.replaceChildren(c); };
    const hit = cache.get(page);
    if (hit) show(hit.canvas); // possibly stale: replaced below without a blank frame
    if (hit?.gen === gen) return;
    const t = window.setTimeout(() => {
      void view.renderPage(page, (WIDTH * Math.min(2, window.devicePixelRatio || 1)) / size.w).then((c) => {
        if (!c) return;
        c.className = "pvt__canvas";
        cache.set(page, { gen, canvas: c });
        show(c);
      });
    }, 30);
    return () => { alive = false; window.clearTimeout(t); };
  }, [view, page, gen, size, cache]);
  return <div ref={host} className="pvt__paper" />;
}
