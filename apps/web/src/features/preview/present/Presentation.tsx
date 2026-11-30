import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, Pointer, Square, X } from "lucide-react";
import type { PageView } from "../pageView";
import { usePreview } from "../store";
import { fitPage, presentKey } from "./keys";
import "./present.css";

const HIDE_MS = 2200;
type Screen = "page" | "black" | "white";

/**
 * Full-screen presentation of the live document: one page (= slide) at a time, fit to the screen. Pages are
 * rasterised at screen resolution through the shared renderer (next page pre-rendered), and re-rendered when the
 * document changes, so collaborators' edits show up while presenting.
 */
export function Presentation({ view, startPage, onClose }: { view: PageView; startPage: number; onClose(page: number): void }) {
  const root = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const pages = usePreview((s) => s.pages);
  const gen = usePreview((s) => s.gen);
  const [page, setPage] = useState(Math.max(1, startPage));
  const [screen, setScreen] = useState<Screen>("page");
  const [laser, setLaser] = useState(false);
  const [controls, setControls] = useState(true);
  const [viewport, setViewport] = useState({ w: window.innerWidth, h: window.innerHeight });
  const [dot, setDot] = useState<{ x: number; y: number } | null>(null);
  const typed = useRef("");
  const hideTimer = useRef(0);
  const cache = useRef(new Map<string, Promise<HTMLCanvasElement | null>>());
  const pageRef = useRef(page);
  pageRef.current = page;

  const close = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    onClose(pageRef.current);
  }, [onClose]);

  const go = useCallback((n: number) => setPage(Math.max(1, Math.min(usePreview.getState().pages || 1, n))), []);

  // enter full screen; leaving it (Esc, browser UI) ends the presentation
  useEffect(() => {
    const el = root.current!;
    let entered = false;
    void el.requestFullscreen?.({ navigationUI: "hide" }).then(() => { entered = true; }, () => undefined);
    const onChange = () => { if (entered && !document.fullscreenElement) onClose(pageRef.current); };
    document.addEventListener("fullscreenchange", onChange);
    el.focus();
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, [onClose]);

  useEffect(() => {
    const onResize = () => setViewport({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => { if (pages && page > pages) setPage(pages); }, [pages, page]);

  // draw the current page; keep the previous canvas until the new one is ready (no flash between slides)
  useLayoutEffect(() => {
    const size = view.pageSizes[page - 1];
    if (!size) return;
    const fit = fitPage(size, viewport);
    const ppp = fit.scale * Math.min(window.devicePixelRatio || 1, 2.5);
    const key = (p: number) => `${gen}:${p}:${ppp.toFixed(3)}`;
    const render = (p: number) => {
      if (!view.pageSizes[p - 1]) return null;
      const k = key(p);
      let hit = cache.current.get(k);
      if (!hit) { hit = view.renderPage(p, ppp); cache.current.set(k, hit); }
      return hit;
    };
    // only this generation/resolution stays cached
    for (const k of [...cache.current.keys()]) if (!k.startsWith(`${gen}:`) || !k.endsWith(`:${ppp.toFixed(3)}`)) cache.current.delete(k);
    let alive = true;
    void render(page)?.then((c) => {
      if (!alive || !c || !stage.current) return;
      c.className = "pres__canvas";
      c.style.width = `${fit.w}px`;
      c.style.height = `${fit.h}px`;
      stage.current.replaceChildren(c);
      void render(page + 1); // pre-render the next slide
    });
    return () => { alive = false; };
  }, [view, page, gen, viewport]);

  const poke = useCallback(() => {
    setControls(true);
    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setControls(false), HIDE_MS);
  }, []);
  useEffect(() => { poke(); return () => window.clearTimeout(hideTimer.current); }, [poke]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const r = presentKey(e, typed.current);
    typed.current = r.typed;
    const a = r.action;
    if (!a) return;
    e.preventDefault();
    e.stopPropagation();
    if (typeof a === "object") { go(a.go); setScreen("page"); return; }
    switch (a) {
      case "next": if (screen !== "page") setScreen("page"); else go(page + 1); break;
      case "prev": if (screen !== "page") setScreen("page"); else go(page - 1); break;
      case "first": go(1); break;
      case "last": go(pages); break;
      case "black": setScreen((s) => (s === "black" ? "page" : "black")); break;
      case "white": setScreen((s) => (s === "white" ? "page" : "white")); break;
      case "laser": setLaser((l) => !l); break;
      case "exit": if (screen !== "page") setScreen("page"); else close(); break;
    }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    poke();
    if (laser) setDot({ x: e.clientX, y: e.clientY });
  };

  // touch: swipe left / right turns the page; a tap on the left third goes back, anywhere else forward
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const swiped = useRef(false);
  const onPointerDown = (e: React.PointerEvent) => { if (e.pointerType !== "mouse") swipe.current = { x: e.clientX, y: e.clientY }; };
  const onPointerUp = (e: React.PointerEvent) => {
    const s = swipe.current; swipe.current = null;
    if (!s || e.pointerType === "mouse" || (e.target as HTMLElement).closest(".pres__bar")) return;
    const dx = e.clientX - s.x, dy = e.clientY - s.y;
    if (Math.abs(dx) > 50 && Math.abs(dx) > 2 * Math.abs(dy)) { swiped.current = true; go(dx < 0 ? page + 1 : page - 1); }
  };
  const onClick = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest(".pres__bar")) return;
    if (swiped.current) { swiped.current = false; return; }
    if (screen !== "page") { setScreen("page"); return; }
    const back = e.shiftKey || ((e.nativeEvent as PointerEvent).pointerType === "touch" && e.clientX < window.innerWidth * 0.3);
    go(back ? page - 1 : page + 1);
  };

  return createPortal(
    <div
      ref={root} className={`pres${controls ? "" : " is-idle"}${laser ? " is-laser" : ""}`} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Presentation"
      onKeyDown={onKeyDown} onPointerMove={onPointerMove} onPointerDown={onPointerDown} onPointerUp={onPointerUp} onClick={onClick} onContextMenu={(e) => { e.preventDefault(); go(page - 1); }}
    >
      <div ref={stage} className="pres__stage" aria-hidden={screen !== "page"} />
      {screen !== "page" && <div className={`pres__blank pres__blank--${screen}`} />}
      {laser && dot && <div className="pres__laser" style={{ transform: `translate(${dot.x}px, ${dot.y}px)` }} aria-hidden="true" />}
      <p className="sr-only" aria-live="polite">Page {page} of {pages}</p>
      <div className="pres__bar" role="toolbar" aria-label="Presentation controls">
        <button type="button" className="pres__btn" aria-label="Previous page" title="Previous (←)" onClick={() => go(page - 1)} disabled={page <= 1}><ChevronLeft size={18} /></button>
        <span className="pres__count tnum">{page} <span>/ {pages}</span></span>
        <button type="button" className="pres__btn" aria-label="Next page" title="Next (→, Space)" onClick={() => go(page + 1)} disabled={page >= pages}><ChevronRight size={18} /></button>
        <span className="pres__sep" />
        <button type="button" className={`pres__btn${laser ? " is-on" : ""}`} aria-pressed={laser} aria-label="Laser pointer" title="Laser pointer (L)" onClick={() => setLaser((l) => !l)}><Pointer size={16} /></button>
        <button type="button" className={`pres__btn${screen === "black" ? " is-on" : ""}`} aria-pressed={screen === "black"} aria-label="Black screen" title="Black screen (B)" onClick={() => setScreen((s) => (s === "black" ? "page" : "black"))}><Square size={15} fill="currentColor" /></button>
        <button type="button" className={`pres__btn${screen === "white" ? " is-on" : ""}`} aria-pressed={screen === "white"} aria-label="White screen" title="White screen (W)" onClick={() => setScreen((s) => (s === "white" ? "page" : "white"))}><Square size={15} /></button>
        <span className="pres__sep" />
        <button type="button" className="pres__btn" aria-label="End presentation" title="End (Esc)" onClick={close}><X size={17} /></button>
      </div>
    </div>,
    document.body,
  );
}
