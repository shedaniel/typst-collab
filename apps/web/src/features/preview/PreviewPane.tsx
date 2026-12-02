import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowLeft, LocateFixed, Columns2, FileDown, Minus, Moon, Plus, RefreshCw, Maximize2, Fullscreen, PanelLeft, Presentation as PresentIcon, Ruler, Copy } from "lucide-react";
import { toast } from "~/lib/toasts";
import type { CollabSession } from "~/features/collab/session";
import { useUi } from "~/lib/uiStore";
import { Tip } from "~/ui/Tooltip";
import { Menu, useMenu, ContextMenu } from "~/ui/Menu";
import { useExportAllowed } from "~/features/export/allowed";
import { useDiagnostics } from "~/features/problems/store";
import { useWorkspace } from "~/features/workspace/store";
import { getMeta } from "@typst-collab/shared";
import { exportPdf, exportPng } from "~/features/export/exportActions";
import { PageView } from "./pageView";
import { PreviewEngine } from "./engine";
import { previewHandle, usePreview } from "./store";
import { useSourceCursor } from "./sourceCursor";
import { jumpToSource } from "./mapping/jump";
import { CursorFollow } from "./mapping/follow";
import { ScrollSync } from "./sync/scrollSync";
import { PageOverlays } from "./overlays/overlays";
import { resolveMargins, type Margins } from "./overlays/geometry";
import { formatLength } from "./overlays/ruler";
import { anyOverlay, usePreviewTools, type RulerUnit } from "./tools";
import { Thumbnails } from "./thumbnails/Thumbnails";
import { Presentation } from "./present/Presentation";
import { stepZoom } from "./zoom";
import type { DocPoint } from "./mapping/lspJump";
import { BootPanel } from "./BootPanel";
import { previewProjectPositions, previewTabPositions, type PreviewPos } from "./previewPositions";
import { collectDiagnostics, useBoot, useBootClock } from "./bootStore";
import { summarize } from "./bootProgress";
import { resetFontPack } from "~/features/fonts/fontPack";
import { fileKind } from "~/features/notes/kind";
import "./preview.css";

/** Starts presentation mode; not a browser-reserved combo on any platform. */
export const PRESENT_SHORTCUT = "Shift-Alt-P";

export function PreviewPane({ session, projectId }: { session: CollabSession; projectId: string }) {
  const scroller = useRef<HTMLDivElement>(null);
  const pagesEl = useRef<HTMLDivElement>(null);
  const zoomLabel = useRef<HTMLButtonElement>(null);
  const [view, setView] = useState<PageView | null>(null);
  const engine = useRef<PreviewEngine | null>(null);
  const overlays = useRef<PageOverlays | null>(null);
  const sync = useRef<ScrollSync | null>(null);
  const zoom = useUi((s) => s.zoom);
  const night = useUi((s) => s.nightPages);
  const setUi = useUi((s) => s.set);
  const { phase, hasDocument, pages, page, ms, zoomPercent, message, bootReason, backDepth, gen } = usePreview();
  const tools = usePreviewTools();
  const diagnostics = useDiagnostics();
  const goto = useWorkspace((s) => s.goto);
  const [reloadKey, setReloadKey] = useState(0);
  const spread = useUi((s) => s.spread);
  const follow = useUi((s) => s.followCursor);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [presenting, setPresenting] = useState<number | null>(null);
  const [geometry, setGeometry] = useState<(Margins | null)[] | null>(null);
  const [pointer, setPointer] = useState<DocPoint | null>(null);
  const toolsMenu = useMenu();
  const canExport = useExportAllowed();
  const projectName = useWorkspaceName(session);

  useEffect(() => {
    const store = usePreview.getState();
    let pending = false;
    const pv = new PageView(scroller.current!, pagesEl.current!, {
      onPages: (n) => store.set({ pages: n, zoomPercent: pv.zoomPercent }),
      onPage: (p) => store.set({ page: p }),
      onError: (m) => console.error("[preview render]", m),
      onSourceJump: (click) => void jumpToSource(click),
      onBack: (d) => store.set({ backDepth: d }),
      onZoom: (z) => { useUi.getState().set("zoom", Math.round(z * 1000) / 1000); store.set({ zoomPercent: pv.zoomPercent }); },
      onLayout: () => { overlays.current?.render(overlayState()); usePreview.getState().set({ zoomPercent: pv.zoomPercent }); },
      // the label follows a running gesture straight in the DOM: React and the store only hear about the settled zoom
      onLiveZoom: (pct) => { if (zoomLabel.current) zoomLabel.current.textContent = `${pct}%`; },
      onRendered: (g) => store.set({ gen: g }),
      onUserScroll: () => sync.current?.previewScrolled(),
    });
    setView(pv);
    overlays.current = new PageOverlays(pv);
    pv.setSpread(useUi.getState().spread);
    pv.setZoom(useUi.getState().zoom);
    const eng = new PreviewEngine(session, projectId);
    engine.current = eng;
    const probe = () => eng.probe();
    const follower = new CursorFollow(pv, probe);
    const busy = () => { const ph = usePreview.getState().phase; return ph === "compiling" || ph === "booting"; };
    // source -> preview: wait for the render that reflects the edit, then (strictly) follow the caret
    const followNow = () => { if (busy()) { pending = true; return; } pending = false; void follower.run(); };
    // Saved positions. The preview shows the whole document, so "where it was" is kept per editor tab (restored when that tab
    // is shown again) and per project (restored when the project or the preview pane comes back). Restoring holds off
    // follow-cursor / synced scroll for a moment, and never recompiles anything: it only scrolls (and zooms if the tab had another zoom).
    let armed = false;
    const restore = (pos: PreviewPos) => { useUi.getState().set("zoom", pos.zoom); useUi.getState().set("spread", pos.spread); pv.restoreViewport(pos); pv.hold(600); };
    const saveProject = () => { if (!armed) return; const here = pv.viewport(); if (here) previewProjectPositions.set(projectId, "", here); };
    // one capture per frame while scrolling: when the pane unmounts its DOM may already be detached (offsets read 0), so the
    // last capture made while it was on screen is what stands
    let saveTimer = 0;
    const saveSoon = () => { if (saveTimer) return; saveTimer = requestAnimationFrame(() => { saveTimer = 0; if (scroller.current?.isConnected) saveProject(); }); };
    scroller.current!.addEventListener("scroll", saveSoon, { passive: true });
    // double-tap toggles fit-width and actual size (touch only; a mouse double-click selects text)
    let lastTap = { t: 0, x: 0, y: 0 };
    const onTap = (e: PointerEvent) => {
      if (e.pointerType === "mouse") return;
      const now = e.timeStamp;
      if (now - lastTap.t < 320 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30) { lastTap = { t: 0, x: 0, y: 0 }; const z = useUi.getState().zoom; useUi.getState().set("zoom", z === "fit" ? 1 : "fit"); }
      else lastTap = { t: now, x: e.clientX, y: e.clientY };
    };
    scroller.current!.addEventListener("pointerup", onTap);
    eng.onArtifact((data, action) => {
      void pv.update(data, action).then(() => {
        if (!armed && pv.pageCount) {
          armed = true;
          const pos = previewProjectPositions.peek(projectId, "");
          if (pos) restore(pos);
        }
        if (pending) followNow();
      });
    });
    const unsubUi = useUi.subscribe((s, prev) => { if (s.zoom !== prev.zoom || s.spread !== prev.spread) saveSoon(); });
    const unsubTabs = useWorkspace.subscribe((s, prev) => {
      if (s.projectId !== projectId || s.active === prev.active || !armed) return;
      const here = pv.viewport();
      // a Markdown note covers this pane (it stays mounted underneath): nothing to remember for it, and nothing to restore while it is on screen
      if (prev.active && here && fileKind(prev.active) !== "markdown") previewTabPositions.set(projectId, prev.active, here); // the position this tab leaves behind
      const next = s.active && fileKind(s.active) !== "markdown" ? previewTabPositions.peek(projectId, s.active) : undefined;
      if (next && pv.pageCount) restore(next); // a tab never visited leaves the preview where it is
    });
    previewHandle.renderPng = (p) => pv.renderPng(p);
    previewHandle.present = () => setPresenting(usePreview.getState().page);
    if (usePreviewTools.getState().syncScroll) sync.current = new ScrollSync(pv, scroller.current!, probe);
    const unsub = useSourceCursor.subscribe(followNow);
    const unsubPhase = usePreview.subscribe((s, p) => { if (pending && p.phase !== s.phase && (s.phase === "idle" || s.phase === "failed")) setTimeout(followNow, 80); });
    return () => {
      unsub(); unsubPhase(); unsubTabs(); unsubUi();
      cancelAnimationFrame(saveTimer);
      scroller.current?.removeEventListener("scroll", saveSoon);
      if (armed && scroller.current?.isConnected) { const here = pv.viewport(); if (here) { previewProjectPositions.set(projectId, "", here); const a = useWorkspace.getState().active; if (a) previewTabPositions.set(projectId, a, here); } }
      previewHandle.renderPng = null;
      previewHandle.present = null;
      sync.current?.destroy();
      sync.current = null;
      overlays.current = null;
      eng.destroy();
      pv.destroy();
      setView(null);
      engine.current = null;
    };
  }, [session, projectId, reloadKey]);

  useEffect(() => { view?.setSpread(spread); }, [view, spread]);
  useEffect(() => { view?.setZoom(zoom); }, [view, zoom]);

  // synced scroll on/off
  useEffect(() => {
    if (!view || !scroller.current) return;
    if (tools.syncScroll && !sync.current) sync.current = new ScrollSync(view, scroller.current, () => engine.current?.probe() ?? Promise.resolve(null));
    if (!tools.syncScroll && sync.current) { sync.current.destroy(); sync.current = null; }
  }, [view, tools.syncScroll]);

  // page margins for the guides: probed once per rendered document while a guide needs them
  const needGeometry = tools.margins || tools.baseline;
  useEffect(() => {
    if (!needGeometry || !view || !gen) return;
    let alive = true;
    const t = window.setTimeout(() => {
      void engine.current?.probe().then((r) => {
        if (!alive) return;
        const sizes = view.pageSizes;
        setGeometry(r?.pages ? sizes.map((s, i) => { const g = r.pages!.find((p) => p.p === i + 1); return g ? resolveMargins(g, s.w, s.h) : null; }) : null);
      });
    }, 250);
    return () => { alive = false; window.clearTimeout(t); };
  }, [needGeometry, view, gen]);

  const overlayState = useCallback(() => {
    const t = usePreviewTools.getState();
    return { margins: t.margins, bleed: t.bleed, baseline: t.baseline, ruler: t.ruler, unit: t.unit, geometry: geometryRef.current };
  }, []);
  const geometryRef = useRef(geometry);
  geometryRef.current = geometry;
  useEffect(() => { overlays.current?.render(overlayState()); }, [view, gen, geometry, tools.margins, tools.bleed, tools.baseline, tools.ruler, tools.unit, overlayState]);

  // presentation shortcut (also while the editor has focus)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code === "KeyP" && e.altKey && e.shiftKey && !e.metaKey && !e.ctrlKey && usePreview.getState().hasDocument && fileKind(useWorkspace.getState().active ?? "") !== "markdown") { e.preventDefault(); setPresenting(usePreview.getState().page); } // (not while a Markdown note covers the pane)
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const errors = useMemo(() => diagnostics.filter((d) => d.severity === "error"), [diagnostics]);
  const warnings = diagnostics.length - errors.length;
  const first = errors[0];
  const stale = phase === "failed" && hasDocument;

  const zoomStep = (dir: 1 | -1) => setUi("zoom", stepZoom((view?.zoomPercent ?? 100) / 100, dir));

  const onKeyDown = (e: React.KeyboardEvent) => {
    const pv = view;
    if (pv && e.altKey && e.key === "ArrowLeft") { e.preventDefault(); pv.back(); return; }
    if (!pv || e.metaKey || e.ctrlKey || e.altKey) return;
    const cur = usePreview.getState().page;
    const go = (n: number) => { e.preventDefault(); pv.goToPage(n); };
    if (e.key === "PageDown" || (e.key === "ArrowRight" && !spread)) go(Math.min(pv.pageCount, cur + (spread ? 2 : 1)));
    else if (e.key === "PageUp" || (e.key === "ArrowLeft" && !spread)) go(Math.max(1, cur - (spread ? 2 : 1)));
    else if (e.key === "Home") go(1);
    else if (e.key === "End") go(pv.pageCount);
    else if (e.key === "+" || e.key === "=") { e.preventDefault(); zoomStep(1); }
    else if (e.key === "-") { e.preventDefault(); zoomStep(-1); }
    else if (e.key === "0") { e.preventDefault(); setUi("zoom", "fit"); }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!tools.ruler || !view) return;
    const at = view.pointAt(e.clientX, e.clientY);
    overlays.current?.setCursor(at);
    setPointer(at);
  };
  const onPointerLeave = () => { overlays.current?.setCursor(null); setPointer(null); };

  const units: RulerUnit[] = ["pt", "mm", "in"];
  const guidesOn = anyOverlay(tools);

  return (
    <section className={`pv${night ? " is-night" : ""}`} aria-label="Preview">
      <div className="pv__bar">
        <div className="pv__status" role="status" aria-live="polite">
          <StatusChip phase={phase} boot={bootReason} hasDocument={hasDocument} ms={ms} errors={errors.length} warnings={warnings} />
        </div>
        <div className="pv__tools">
          {backDepth > 0 && <Tip label="Back to where you were" shortcut="Alt-ArrowLeft"><button type="button" className="btn btn--sm pv__back" onClick={() => view?.back()}><ArrowLeft size={13} /> Back</button></Tip>}
          <Tip label={tools.thumbnails ? "Hide page thumbnails" : "Show page thumbnails"}><button type="button" className={`icon-btn icon-btn--sm${tools.thumbnails ? " is-on" : ""}`} aria-label="Page thumbnails" aria-pressed={tools.thumbnails} onClick={() => tools.toggle("thumbnails")}><PanelLeft size={14} /></button></Tip>
          <span className="pv__page tnum" aria-label={`Page ${page} of ${pages}`}>{pages ? `${page} / ${pages}` : "–"}</span>
          <span className="pv__sep" />
          <Tip label="Zoom out" shortcut="-"><button type="button" className="icon-btn icon-btn--sm" aria-label="Zoom out" onClick={() => zoomStep(-1)}><Minus size={15} /></button></Tip>
          <Tip label={zoom === "fit" ? "Actual size" : "Fit width"} desc="Pinch or Ctrl/Cmd-scroll to zoom at the pointer"><button ref={zoomLabel} type="button" className="pv__zoom tnum" onClick={() => setUi("zoom", zoom === "fit" ? 1 : "fit")} aria-label={`Zoom ${zoomPercent}%. Click to ${zoom === "fit" ? "use 100%" : "fit width"}`}>{`${zoomPercent}%`}</button></Tip>
          <Tip label="Zoom in" shortcut="+"><button type="button" className="icon-btn icon-btn--sm" aria-label="Zoom in" onClick={() => zoomStep(1)}><Plus size={15} /></button></Tip>
          <Tip label="Fit width" shortcut="0"><button type="button" className={`icon-btn icon-btn--sm${zoom === "fit" ? " is-on" : ""}`} aria-label="Fit width" aria-pressed={zoom === "fit"} onClick={() => setUi("zoom", "fit")}><Maximize2 size={14} /></button></Tip>
          <Tip label="Fit whole page"><button type="button" className={`pv__extra icon-btn icon-btn--sm${zoom === "page" ? " is-on" : ""}`} aria-label="Fit whole page" aria-pressed={zoom === "page"} onClick={() => setUi("zoom", "page")}><Fullscreen size={14} /></button></Tip>
          <Tip label="Two-page spread"><button type="button" className={`pv__extra icon-btn icon-btn--sm${spread ? " is-on" : ""}`} aria-label="Two-page spread" aria-pressed={spread} onClick={() => setUi("spread", !spread)}><Columns2 size={14} /></button></Tip>
          <span className="pv__sep" />
          <Tip label="Page guides & sync" desc="Margins, bleed, baseline grid, ruler, synced scroll"><button ref={toolsMenu.ref} type="button" className={`icon-btn icon-btn--sm${guidesOn || tools.syncScroll ? " is-on" : ""}`} aria-label="Page guides and sync" aria-haspopup="menu" aria-expanded={toolsMenu.open} onClick={toolsMenu.toggle}><Ruler size={14} /></button></Tip>
          <Tip label="Present" shortcut={PRESENT_SHORTCUT} desc="Full screen, one page at a time"><button type="button" className="icon-btn icon-btn--sm" aria-label="Present" disabled={!hasDocument} onClick={() => setPresenting(page)}><PresentIcon size={14} /></button></Tip>
          <Tip label="Dim pages for dark rooms"><button type="button" className={`pv__extra icon-btn icon-btn--sm${night ? " is-on" : ""}`} aria-label="Night pages" aria-pressed={night} onClick={() => setUi("nightPages", !night)}><Moon size={14} /></button></Tip>
          {canExport && <Tip label="Download PDF"><button type="button" className="pv__extra icon-btn icon-btn--sm" aria-label="Download PDF" onClick={() => void exportPdf(projectId, projectName)}><FileDown size={14} /></button></Tip>}
          <Tip label={follow ? "Follow cursor: on" : "Follow cursor: off"} desc="Scrolls to the text you are typing, only when it can be located exactly"><button type="button" className={`pv__extra icon-btn icon-btn--sm${follow ? " is-on" : ""}`} aria-label="Follow cursor" aria-pressed={follow} onClick={() => setUi("followCursor", !follow)}><LocateFixed size={14} /></button></Tip>
          <Tip label="Recompile"><button type="button" className="icon-btn icon-btn--sm" aria-label="Recompile" onClick={() => engine.current?.refresh()}><RefreshCw size={14} className={phase === "compiling" ? "spin" : ""} /></button></Tip>
        </div>
      </div>
      <Menu
        open={toolsMenu.open} onClose={toolsMenu.close} anchor={toolsMenu.ref} placement="bottom-end" label="Page guides and sync"
        items={[
          { heading: "Guides" },
          { id: "margins", label: "Page & margins", hint: geometry === null && tools.margins && hasDocument ? "Margins unavailable" : undefined, checked: tools.margins, onSelect: () => tools.toggle("margins") },
          { id: "bleed", label: "Bleed (3 mm)", checked: tools.bleed, onSelect: () => tools.toggle("bleed") },
          { id: "baseline", label: "Baseline grid (8 pt)", checked: tools.baseline, onSelect: () => tools.toggle("baseline") },
          { id: "ruler", label: "Ruler & coordinates", checked: tools.ruler, onSelect: () => tools.toggle("ruler") },
          { heading: "Units" },
          ...units.map((u) => ({ id: `unit-${u}`, label: u === "pt" ? "Points" : u === "mm" ? "Millimetres" : "Inches", checked: tools.unit === u, onSelect: () => tools.set("unit", u) })),
          { separator: true },
          { id: "sync", label: "Synced scrolling", hint: "Editor ↔ preview", checked: tools.syncScroll, onSelect: () => tools.toggle("syncScroll") },
          { id: "thumbs", label: "Page thumbnails", checked: tools.thumbnails, onSelect: () => tools.toggle("thumbnails") },
        ]}
      />

      <div className="pv__stage">
        <div className="pv__body">
          {tools.thumbnails && view && hasDocument && <Thumbnails view={view} onGo={(n) => view.goToPage(n)} />}
          <div
            ref={scroller} className={`pv__scroll${stale ? " is-stale" : ""}${tools.ruler ? " is-measuring" : ""}`} tabIndex={0} role="region"
            aria-label="Document pages. Arrow keys, Page Up and Page Down move between pages; plus and minus zoom. Cmd or Ctrl-click text to open its source."
            onKeyDown={onKeyDown} onPointerMove={onPointerMove} onPointerLeave={onPointerLeave} onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY }); }}
          >
            <div ref={pagesEl} className="pv__pages" />
          </div>
        </div>
        {tools.ruler && pointer && (
          <div className="pv__coords tnum" aria-hidden="true">
            <span>p {pointer.page}</span><span>x {formatLength(pointer.x, tools.unit)}</span><span>y {formatLength(pointer.y, tools.unit)}</span>
          </div>
        )}
        {!hasDocument && <PreviewEmpty phase={phase} message={message} firstError={first?.message} onRetry={() => { resetFontPack(); if (session.connection !== "connected") session.provider.connect(); setReloadKey((k) => k + 1); }} />}
        {hasDocument && phase === "crashed" && (
          <div className="pv__overlay" role="alert">
            <div className="pv__error pv__error--engine">
              <AlertTriangle size={14} aria-hidden="true" />
              <span className="pv__error-msg" title={message ?? undefined}>The preview engine stopped after repeated restarts</span>
              <button type="button" className="btn btn--sm" onClick={() => engine.current?.restart()}><RefreshCw size={13} /> Retry</button>
              <button type="button" className="btn btn--sm" onClick={copyDiagnostics}><Copy size={13} /> Copy diagnostics</button>
            </div>
            <span className="pv__stale">Showing last successful compile</span>
          </div>
        )}
        {hasDocument && first && phase !== "crashed" && (
          <div className="pv__overlay" role="alert">
            <button type="button" className="pv__error" onClick={() => first.file && goto({ path: first.file, line: first.line, column: first.column, endLine: first.endLine, endColumn: first.endColumn })}>
              <AlertTriangle size={14} aria-hidden="true" />
              <span className="pv__error-msg">{first.message}</span>
              <span className="pv__error-loc">{first.file ? `${first.file}:${first.line}` : ""}{errors.length > 1 ? ` · +${errors.length - 1} more` : ""}</span>
            </button>
            {stale && <span className="pv__stale">Showing last successful compile</span>}
          </div>
        )}
      </div>
      <ContextMenu
        point={menu} onClose={() => setMenu(null)}
        items={[
          { id: "in", label: "Zoom in", shortcut: "+", onSelect: () => zoomStep(1) },
          { id: "out", label: "Zoom out", shortcut: "-", onSelect: () => zoomStep(-1) },
          { id: "fit", label: "Fit width", shortcut: "0", checked: zoom === "fit", onSelect: () => setUi("zoom", "fit") },
          { id: "page", label: "Fit whole page", checked: zoom === "page", onSelect: () => setUi("zoom", "page") },
          { id: "spread", label: "Two-page spread", checked: spread, onSelect: () => setUi("spread", !spread) },
          { separator: true },
          { id: "present", label: "Present from this page", shortcut: PRESENT_SHORTCUT, disabled: !hasDocument, onSelect: () => setPresenting(page) },
          ...(canExport ? [{ id: "pdf", label: "Download PDF", onSelect: () => void exportPdf(projectId, projectName) }, { id: "png", label: `Save page ${page} as PNG`, disabled: !hasDocument, onSelect: () => void exportPng(projectName) }] : []),
          { id: "re", label: "Recompile", onSelect: () => engine.current?.refresh() },
        ]}
      />
      {presenting !== null && view && (
        <Presentation view={view} startPage={presenting} onClose={(p) => { setPresenting(null); view.goToPage(p, false); scroller.current?.focus({ preventScroll: true }); }} />
      )}
    </section>
  );
}

function useWorkspaceName(session: CollabSession) {
  const [name, setName] = useState("document");
  useEffect(() => {
    const meta = getMeta(session.doc);
    const read = () => { const n = meta.get("name"); if (typeof n === "string" && n) setName(n); };
    read();
    meta.observe(read);
    return () => meta.unobserve(read);
  }, [session]);
  return name;
}

function copyDiagnostics() {
  void navigator.clipboard?.writeText(collectDiagnostics()).then(() => toast.success("Diagnostics copied"), () => toast.error("Couldn’t copy", "Select the text in the console instead (filter: preview)."));
}

function StatusChip({ phase, boot, hasDocument, ms, errors, warnings }: { phase: string; boot: string | null; hasDocument: boolean; ms: number | null; errors: number; warnings: number }) {
  const bootState = useBoot((s) => s.state);
  const now = useBootClock(!hasDocument);
  if (!hasDocument && (phase === "booting" || phase === "compiling" || (phase === "crashed" && Object.values(bootState.steps).some((x) => x.status === "failed")))) {
    const sum = summarize(bootState, now);
    const cls = sum.health === "failed" ? "chip--error" : sum.health === "stalled" || sum.health === "slow" ? "chip--warn" : "chip--busy";
    const text = sum.health === "slow" ? `${sum.chip}, slow connection?` : sum.chip;
    return <Tip label={sum.focus ? `${sum.focus.id}: ${sum.focus.status}` : "Starting"} desc="Details are in the preview panel."><span className={`chip ${cls}`}>{sum.health === "failed" ? <span className="chip__dot" /> : <span className="spinner" />}{text}{bootState.offline ? " · offline" : ""}</span></Tip>;
  }
  if (phase === "booting") return <span className="chip chip--busy"><span className="spinner" />{boot === "fonts" ? "Loading fonts" : boot === "recover" ? "Restarting typesetter" : "Starting typesetter"}</span>;
  if (phase === "compiling") return <span className="chip chip--busy"><span className="spinner" />Compiling</span>;
  if (phase === "crashed") return <span className="chip chip--error">Engine stopped</span>;
  if (errors) return <span className="chip chip--error"><span className="chip__dot" />{errors} {errors === 1 ? "error" : "errors"}</span>;
  return (
    <span className="chip chip--ok">
      <span className="chip__dot" />Up to date{ms != null && <span className="chip__ms tnum"> · {ms} ms</span>}
      {warnings > 0 && <span className="chip__warn"> · {warnings} {warnings === 1 ? "warning" : "warnings"}</span>}
    </span>
  );
}

function PreviewEmpty({ phase, message, firstError, onRetry }: { phase: string; message: string | null; firstError?: string; onRetry(): void }) {
  const startFailed = useBoot((s) => Object.values(s.state.steps).some((x) => x.status === "failed"));
  if (phase === "crashed" && startFailed) {
    return (
      <div className="pv__empty pv__empty--loading" role="alert">
        <h3>The preview could not start</h3>
        <BootPanel onRetry={onRetry} />
      </div>
    );
  }
  if (phase === "crashed") {
    return (
      <div className="pv__empty" role="alert">
        <h3>The preview engine stopped</h3>
        <p className="pv__empty-mono">{message}</p>
        <button type="button" className="btn" onClick={onRetry}>Restart preview</button>
      </div>
    );
  }
  if (phase === "failed" && firstError) {
    return (
      <div className="pv__empty" role="alert">
        <h3>Nothing to show yet</h3>
        <p className="pv__empty-mono">{firstError}</p>
        <p>Fix the error and the page appears here on its own.</p>
      </div>
    );
  }
  return (
    <div className="pv__empty pv__empty--loading" aria-busy="true">
      <div className="pv__sheet" aria-hidden="true">{[80, 55, 92, 70, 40, 88, 62].map((w, i) => <div key={i} className="skeleton" style={{ width: `${w}%` }} />)}</div>
      <BootPanel onRetry={onRetry} />
    </div>
  );
}
