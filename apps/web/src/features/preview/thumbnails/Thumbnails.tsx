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

  // keep the current page's thumbnail in view
  useEffect(() => {
    const el = box.current, i = current - 1;
    if (!el || layout.tops[i] === undefined) return;
    const top = layout.tops[i]!, bottom = top + layout.heights[i]!;
    if (top < el.scrollTop + GAP || bottom > el.scrollTop + el.clientHeight - GAP) el.scrollTo({ top: Math.max(0, top - el.clientHeight / 3), behavior: "smooth" });
  }, [current, layout]);

  const items = [];
  for (let i = a; i <= b; i++) {
    items.push(
      <button
        key={i} type="button" className={`pvt__item${i + 1 === current ? " is-current" : ""}`} style={{ top: layout.tops[i], height: layout.heights[i] }}
        aria-label={`Page ${i + 1}`} aria-current={i + 1 === current ? "page" : undefined} onClick={() => onGo(i + 1)}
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
