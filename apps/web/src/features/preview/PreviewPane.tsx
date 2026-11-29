import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowLeft, LocateFixed, Columns2, FileDown, Minus, Moon, Plus, RefreshCw, Maximize2, Fullscreen } from "lucide-react";
import type { CollabSession } from "~/features/collab/session";
import { useUi } from "~/lib/uiStore";
import { Tip } from "~/ui/Tooltip";
import { useDiagnostics } from "~/features/problems/store";
import { useWorkspace } from "~/features/workspace/store";
import { PageView } from "./pageView";
import { PreviewEngine } from "./engine";
import { previewHandle, usePreview } from "./store";
import "./preview.css";

import { ContextMenu } from "~/ui/Menu";
import { getMeta } from "@typst-collab/shared";
import { exportPdf, exportPng } from "~/features/export/exportActions";
import { jumpToRenderedText } from "./sourceJump";
import { useSourceCursor } from "./sourceCursor";

const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3];

export function PreviewPane({ session, projectId }: { session: CollabSession; projectId: string }) {
  const scroller = useRef<HTMLDivElement>(null);
  const pagesEl = useRef<HTMLDivElement>(null);
  const view = useRef<PageView | null>(null);
  const engine = useRef<PreviewEngine | null>(null);
  const zoom = useUi((s) => s.zoom);
  const night = useUi((s) => s.nightPages);
  const setUi = useUi((s) => s.set);
  const { phase, hasDocument, pages, page, ms, zoomPercent, message, bootReason, backDepth } = usePreview();
  const diagnostics = useDiagnostics();
  const goto = useWorkspace((s) => s.goto);
  const [reloadKey, setReloadKey] = useState(0);
  const spread = useUi((s) => s.spread);
  const follow = useUi((s) => s.followCursor);
  const pending = useRef(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const projectName = useWorkspaceName(session);

  useEffect(() => {
    const store = usePreview.getState();
    const pv = new PageView(scroller.current!, pagesEl.current!, {
      onPages: (n) => store.set({ pages: n, zoomPercent: pv.zoomPercent }),
      onPage: (p) => store.set({ page: p }),
      onError: (m) => console.error("[preview render]", m),
      onSourceJump: jumpToRenderedText,
      onBack: (d) => store.set({ backDepth: d }),
    });
    view.current = pv;
    pv.setSpread(useUi.getState().spread);
    pv.setZoom(useUi.getState().zoom);
    const eng = new PreviewEngine(session, projectId);
    engine.current = eng;
    eng.onArtifact((data, action) => { void pv.update(data, action).then(() => { store.set({ zoomPercent: pv.zoomPercent }); if (pending.current) void follow_(); }); });
    previewHandle.renderPng = (p) => pv.renderPng(p);
    // source -> preview: wait for the render that reflects the edit, then bring the matching spot into view
    async function follow_() {
      if (!useUi.getState().followCursor || pv.userIsBusy) { pending.current = false; return; }
      const phase = usePreview.getState().phase;
      if (phase === "compiling" || phase === "booting") { pending.current = true; return; } // layout is about to change
      pending.current = false;
      const { query, ratio } = useSourceCursor.getState();
      const hit = await pv.locate(query, ratio);
      if (hit && !pv.userIsBusy) pv.revealPoint(hit.page, hit.y, hit.exact);
    }
    const unsub = useSourceCursor.subscribe(() => { pending.current = true; if (usePreview.getState().phase !== "compiling") void follow_(); });
    const unsubPhase = usePreview.subscribe((s, p) => { if (pending.current && p.phase !== s.phase && (s.phase === "idle" || s.phase === "failed")) setTimeout(() => void follow_(), 80); });
    return () => {
      unsub(); unsubPhase();
      previewHandle.renderPng = null;
      eng.destroy();
      pv.destroy();
      view.current = null;
      engine.current = null;
    };
  }, [session, projectId, reloadKey]);

  useEffect(() => { view.current?.setSpread(spread); usePreview.getState().set({ zoomPercent: view.current?.zoomPercent ?? 100 }); }, [spread]);

  useEffect(() => { view.current?.setZoom(zoom); usePreview.getState().set({ zoomPercent: view.current?.zoomPercent ?? 100 }); }, [zoom]);

  const errors = useMemo(() => diagnostics.filter((d) => d.severity === "error"), [diagnostics]);
  const warnings = diagnostics.length - errors.length;
  const first = errors[0];
  const stale = phase === "failed" && hasDocument;

  const stepZoom = (dir: 1 | -1) => {
    const cur = (view.current?.zoomPercent ?? 100) / 100;
    const next = dir > 0 ? ZOOM_STEPS.find((z) => z > cur + 0.01) : [...ZOOM_STEPS].reverse().find((z) => z < cur - 0.01);
    if (next) setUi("zoom", next);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const pv = view.current;
    if (pv && e.altKey && e.key === "ArrowLeft") { e.preventDefault(); pv.back(); return; }
    if (!pv || e.metaKey || e.ctrlKey || e.altKey) return;
    const cur = usePreview.getState().page;
    const go = (n: number) => { e.preventDefault(); pv.goToPage(n); };
    if (e.key === "PageDown" || (e.key === "ArrowRight" && !spread)) go(Math.min(pv.pageCount, cur + (spread ? 2 : 1)));
    else if (e.key === "PageUp" || (e.key === "ArrowLeft" && !spread)) go(Math.max(1, cur - (spread ? 2 : 1)));
    else if (e.key === "Home") go(1);
    else if (e.key === "End") go(pv.pageCount);
    else if (e.key === "+" || e.key === "=") { e.preventDefault(); stepZoom(1); }
    else if (e.key === "-") { e.preventDefault(); stepZoom(-1); }
    else if (e.key === "0") { e.preventDefault(); setUi("zoom", "fit"); }
  };

  const onWheel = (e: React.WheelEvent) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    stepZoom(e.deltaY < 0 ? 1 : -1);
  };

  return (
    <section className="pv" aria-label="Preview">
      <div className="pv__bar">
        <div className="pv__status" role="status" aria-live="polite">
          <StatusChip phase={phase} boot={bootReason} ms={ms} errors={errors.length} warnings={warnings} />
        </div>
        <div className="pv__tools">
          {backDepth > 0 && <Tip label="Back to where you were" shortcut="Alt-ArrowLeft"><button type="button" className="btn btn--sm pv__back" onClick={() => view.current?.back()}><ArrowLeft size={13} /> Back</button></Tip>}
          <span className="pv__page tnum" aria-label={`Page ${page} of ${pages}`}>{pages ? `${page} / ${pages}` : "–"}</span>
          <span className="pv__sep" />
          <Tip label="Zoom out"><button type="button" className="icon-btn icon-btn--sm" aria-label="Zoom out" onClick={() => stepZoom(-1)}><Minus size={15} /></button></Tip>
          <button type="button" className="pv__zoom tnum" onClick={() => setUi("zoom", zoom === "fit" ? 1 : "fit")} aria-label={`Zoom ${zoomPercent}%. Click to ${zoom === "fit" ? "use 100%" : "fit width"}`}>{zoomPercent}%</button>
          <Tip label="Zoom in"><button type="button" className="icon-btn icon-btn--sm" aria-label="Zoom in" onClick={() => stepZoom(1)}><Plus size={15} /></button></Tip>
          <Tip label="Fit width"><button type="button" className={`icon-btn icon-btn--sm${zoom === "fit" ? " is-on" : ""}`} aria-label="Fit width" aria-pressed={zoom === "fit"} onClick={() => setUi("zoom", "fit")}><Maximize2 size={14} /></button></Tip>
          <Tip label="Fit whole page"><button type="button" className={`pv__extra icon-btn icon-btn--sm${zoom === "page" ? " is-on" : ""}`} aria-label="Fit whole page" aria-pressed={zoom === "page"} onClick={() => setUi("zoom", "page")}><Fullscreen size={14} /></button></Tip>
          <Tip label="Two-page spread"><button type="button" className={`pv__extra icon-btn icon-btn--sm${spread ? " is-on" : ""}`} aria-label="Two-page spread" aria-pressed={spread} onClick={() => setUi("spread", !spread)}><Columns2 size={14} /></button></Tip>
          <span className="pv__sep" />
          <Tip label="Dim pages for dark rooms"><button type="button" className={`pv__extra icon-btn icon-btn--sm${night ? " is-on" : ""}`} aria-label="Night pages" aria-pressed={night} onClick={() => setUi("nightPages", !night)}><Moon size={14} /></button></Tip>
          <Tip label="Download PDF"><button type="button" className="icon-btn icon-btn--sm" aria-label="Download PDF" onClick={() => void exportPdf(projectId, projectName)}><FileDown size={14} /></button></Tip>
          <Tip label={follow ? "Follow cursor: on" : "Follow cursor: off"} desc="Scrolls the preview to where you are typing"><button type="button" className={`pv__extra icon-btn icon-btn--sm${follow ? " is-on" : ""}`} aria-label="Follow cursor" aria-pressed={follow} onClick={() => setUi("followCursor", !follow)}><LocateFixed size={14} /></button></Tip>
          <Tip label="Recompile"><button type="button" className="icon-btn icon-btn--sm" aria-label="Recompile" onClick={() => engine.current?.refresh()}><RefreshCw size={14} className={phase === "compiling" ? "spin" : ""} /></button></Tip>
        </div>
      </div>

      <div className="pv__stage">
        <div ref={scroller} className={`pv__scroll${night ? " is-night" : ""}${stale ? " is-stale" : ""}`} tabIndex={0} role="region" aria-label="Document pages. Arrow keys, Page Up and Page Down move between pages; plus and minus zoom." onWheel={onWheel} onKeyDown={onKeyDown} onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY }); }}>
          <div ref={pagesEl} className="pv__pages" />
        </div>
        {!hasDocument && <PreviewEmpty phase={phase} message={message} firstError={first?.message} onRetry={() => setReloadKey((k) => k + 1)} />}
        {hasDocument && first && (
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
          { id: "in", label: "Zoom in", shortcut: "+", onSelect: () => stepZoom(1) },
          { id: "out", label: "Zoom out", shortcut: "-", onSelect: () => stepZoom(-1) },
          { id: "fit", label: "Fit width", shortcut: "0", checked: zoom === "fit", onSelect: () => setUi("zoom", "fit") },
          { id: "page", label: "Fit whole page", checked: zoom === "page", onSelect: () => setUi("zoom", "page") },
          { id: "spread", label: "Two-page spread", checked: spread, onSelect: () => setUi("spread", !spread) },
          { separator: true },
          { id: "pdf", label: "Download PDF", onSelect: () => void exportPdf(projectId, projectName) },
          { id: "png", label: `Save page ${page} as PNG`, disabled: !hasDocument, onSelect: () => void exportPng(projectName) },
          { id: "re", label: "Recompile", onSelect: () => engine.current?.refresh() },
        ]}
      />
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

function StatusChip({ phase, boot, ms, errors, warnings }: { phase: string; boot: string | null; ms: number | null; errors: number; warnings: number }) {
  if (phase === "booting") return <span className="chip chip--busy"><span className="spinner" />{boot === "fonts" ? "Loading fonts" : "Starting typesetter"}</span>;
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
      <p className="pv__empty-note">{phase === "booting" ? "Warming up the typesetter" : "Setting your first page"}</p>
    </div>
  );
}
