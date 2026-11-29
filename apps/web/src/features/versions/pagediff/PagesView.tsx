import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, RefreshCw, X } from "lucide-react";
import { getAssets, getFiles, getMainFile, type Version, type VersionSummary } from "@typst-collab/shared";
import type { CollabSession } from "~/features/collab/session";
import { api } from "~/lib/api";
import { absoluteTime } from "~/lib/time";
import { Tip } from "~/ui/Tooltip";
import type { Snapshot } from "./compile";
import { nextChange, type PageStatus } from "./diff";
import type { PageDiff } from "./run";
import { usePageDiff, type DiffState } from "./usePageDiff";
import "./pagediff.css";

type Mode = "side" | "overlay" | "swipe";
const MODES: { id: Mode; label: string; desc: string }[] = [
  { id: "side", label: "Side by side", desc: "Saved on the left, newer on the right" },
  { id: "overlay", label: "Overlay", desc: "Newer page with changed regions highlighted" },
  { id: "swipe", label: "Swipe", desc: "Drag the divider to wipe between both" },
];
const STATUS_LABEL: Record<PageStatus, string> = { same: "Same", changed: "Changed", added: "Added", removed: "Removed" };

function liveSnapshot(session: CollabSession): Snapshot {
  const files: Snapshot["files"] = {};
  getFiles(session.doc).forEach((t, p) => (files[p] = t.toString()));
  return { files, assets: Object.fromEntries(getAssets(session.doc).entries()), mainFile: getMainFile(session.doc) };
}
const versionSnapshot = (v: Version): Snapshot => ({ files: v.files, assets: v.assets, mainFile: v.mainFile });

interface Props { session: CollabSession; projectId: string; version: VersionSummary; full: Version }

/** Rendered-page comparison: the saved version (A) against the current project or another version (B). */
export function PagesView({ session, projectId, version, full }: Props) {
  const { state, pages, start, cancel } = usePageDiff(projectId);
  const [against, setAgainst] = useState<string>("current");
  const others = useOthers(projectId, version.id);
  const [sel, setSel] = useState(0);
  const [mode, setMode] = useState<Mode>("side");
  const root = useRef<HTMLDivElement>(null);

  const run = () => void start(
    async () => versionSnapshot(full),
    async () => (against === "current" ? liveSnapshot(session) : versionSnapshot(await api.version(projectId, against))),
  );
  useEffect(run, [full, against]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { setSel(0); }, [full, against]);
  // jump to the first change once it shows up
  const firstChange = pages.findIndex((p) => p.status !== "same");
  const jumped = useRef(false);
  useEffect(() => { jumped.current = false; }, [full, against]);
  useEffect(() => { if (!jumped.current && firstChange >= 0) { jumped.current = true; setSel(firstChange); } }, [firstChange]);

  const statuses = useMemo(() => pages.map((p) => p.status), [pages]);
  const changes = statuses.filter((s) => s !== "same").length;
  const changeIdx = statuses.slice(0, sel + 1).filter((s) => s !== "same").length;
  const go = (dir: 1 | -1) => { const n = nextChange(statuses, sel, dir); if (n != null) setSel(n); };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.metaKey || e.ctrlKey || e.altKey || (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) && (t as HTMLInputElement).type !== "range") || t?.isContentEditable) return;
      if (!root.current?.isConnected) return;
      if (e.key === "j" || e.key === "]") { e.preventDefault(); go(1); }
      else if (e.key === "k" || e.key === "[") { e.preventDefault(); go(-1); }
      else if (e.key === "1" || e.key === "2" || e.key === "3") setMode(MODES[Number(e.key) - 1]!.id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const page = pages[sel];
  const labelA = `Saved ${absoluteTime(version.createdAt)}`;
  const labelB = against === "current" ? "Current" : (() => { const o = others.find((v) => v.id === against); return o ? `${o.label ?? "Snapshot"} · ${absoluteTime(o.createdAt)}` : "Other version"; })();

  return (
    <div className="pdiff" ref={root}>
      <div className="pdiff__bar">
        <label className="pdiff__against">
          <span>Compare with</span>
          <select className="input input--sm" value={against} onChange={(e) => setAgainst(e.target.value)} aria-label="Compare the saved version with">
            <option value="current">Current project</option>
            {others.map((v) => <option key={v.id} value={v.id}>{v.label ?? "Snapshot"} · {absoluteTime(v.createdAt)}</option>)}
          </select>
        </label>
        <div className="segmented" role="group" aria-label="View">
          {MODES.map((m, i) => (
            <Tip key={m.id} label={m.label} desc={m.desc} shortcut={String(i + 1)}>
              <button type="button" aria-pressed={mode === m.id} onClick={() => setMode(m.id)}>{m.label}</button>
            </Tip>
          ))}
        </div>
        <div className="pdiff__nav">
          <span className="pdiff__count tnum" aria-live="polite">{changes ? `Change ${Math.max(1, changeIdx)} of ${changes}` : state.phase === "done" ? "No visual changes" : ""}</span>
          <Tip label="Previous change" shortcut="K"><button type="button" className="icon-btn icon-btn--sm" aria-label="Previous change" disabled={!changes} onClick={() => go(-1)}><ChevronUp size={15} /></button></Tip>
          <Tip label="Next change" shortcut="J"><button type="button" className="icon-btn icon-btn--sm" aria-label="Next change" disabled={!changes} onClick={() => go(1)}><ChevronDown size={15} /></button></Tip>
        </div>
      </div>

      <StatusLine state={state} onCancel={cancel} onRetry={run} pages={pages.length} />

      <div className="pdiff__grid">
        <ol className="pdiff__list" aria-label="Pages">
          {pages.map((p) => (
            <li key={p.index}>
              <button type="button" className={`ppage${sel === p.index ? " is-active" : ""} ppage--${p.status}`} aria-current={sel === p.index} onClick={() => setSel(p.index)}>
                <span className="ppage__thumb" aria-hidden="true">{(p.b ?? p.a) && <img src={(p.b ?? p.a)!.url} alt="" loading="lazy" decoding="async" />}</span>
                <span className="ppage__name">Page {p.index + 1}</span>
                <span className={`pbadge pbadge--${p.status}`}>{STATUS_LABEL[p.status]}{p.status === "changed" && <span className="tnum"> {pct(p.ratio)}</span>}</span>
              </button>
            </li>
          ))}
        </ol>
        <div className="pdiff__detail">
          {page ? <PageDetail key={`${page.index}-${mode}`} page={page} mode={mode} labelA={labelA} labelB={labelB} />
            : state.phase === "running" ? <div className="pdiff__placeholder"><span className="spinner" /> Setting the pages</div>
            : state.phase === "done" ? <div className="pdiff__placeholder">Neither side has any pages.</div> : null}
        </div>
      </div>
    </div>
  );
}

const pct = (r: number) => (r >= 0.1 ? `${Math.round(r * 100)}%` : r >= 0.001 ? `${(r * 100).toFixed(1)}%` : "<0.1%");

function useOthers(projectId: string, exclude: string) {
  const [list, setList] = useState<VersionSummary[]>([]);
  useEffect(() => { let live = true; api.versions(projectId).then((v) => live && setList(v.filter((x) => x.id !== exclude)), () => undefined); return () => { live = false; }; }, [projectId, exclude]);
  return list;
}

function StatusLine({ state, onCancel, onRetry, pages }: { state: DiffState; onCancel(): void; onRetry(): void; pages: number }) {
  if (state.phase === "running") {
    const p = state.progress;
    const text = p.step === "compile" ? (p.side === "a" ? "Compiling the saved version" : "Compiling the version to compare with") : `Rendering and comparing page ${Math.min(p.done + 1, p.total)} of ${p.total}`;
    const frac = p.step === "compile" ? (p.side === "a" ? 0.05 : 0.2) : 0.25 + 0.75 * (p.total ? p.done / p.total : 0);
    return (
      <div className="pdiff__status" role="status">
        <span className="spinner" /><span className="pdiff__status-text">{text}</span>
        <span className="pdiff__progress" aria-hidden="true"><span style={{ transform: `scaleX(${frac})` }} /></span>
        <button type="button" className="btn btn--sm btn--ghost" onClick={onCancel}><X size={13} /> Cancel</button>
      </div>
    );
  }
  if (state.phase === "error") {
    return (
      <div className="pdiff__status pdiff__status--error" role="alert">
        <span className="pdiff__status-text"><strong>{state.side === "a" ? "The saved version doesn’t compile" : state.side === "b" ? "The compared version doesn’t compile" : "Couldn’t compare the pages"}</strong> <code>{state.message}</code>{state.where && <span className="pdiff__where"> {state.where}</span>}</span>
        <button type="button" className="btn btn--sm" onClick={onRetry}><RefreshCw size={13} /> Retry</button>
      </div>
    );
  }
  if (state.phase === "cancelled") {
    return (
      <div className="pdiff__status" role="status">
        <span className="pdiff__status-text">Stopped{pages ? ` after ${pages} page${pages === 1 ? "" : "s"}` : ""}.</span>
        <button type="button" className="btn btn--sm" onClick={onRetry}><RefreshCw size={13} /> Compare again</button>
      </div>
    );
  }
  return null;
}

/** A frame with the aspect of the union of both pages; images sit top-left at their own size. */
function Frame({ page, children, label }: { page: PageDiff; children: React.ReactNode; label?: string }) {
  return (
    <figure className="pframe">
      {label && <figcaption className="pframe__label">{label}</figcaption>}
      <div className="pframe__sheet" style={{ aspectRatio: `${page.width} / ${page.height}` }}>{children}</div>
    </figure>
  );
}

function Img({ page, side }: { page: PageDiff; side: "a" | "b" }) {
  const im = page[side];
  if (!im) return <div className={`pframe__none pframe__none--${side}`}>{side === "a" ? "Not in this version" : "Page removed"}</div>;
  return <img className="pframe__img" src={im.url} alt={`Page ${page.index + 1}, ${side === "a" ? "saved" : "newer"}`} style={{ width: `${(im.width / page.width) * 100}%`, height: `${(im.height / page.height) * 100}%` }} draggable={false} />;
}

function Boxes({ page }: { page: PageDiff }) {
  if (page.status === "same" || page.status === "added" || page.status === "removed") return null;
  return (
    <div className="pframe__boxes" aria-hidden="true">
      {page.boxes.map((b, i) => <span key={i} style={{ left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%` }} />)}
    </div>
  );
}

function PageDetail({ page, mode, labelA, labelB }: { page: PageDiff; mode: Mode; labelA: string; labelB: string }) {
  const [ghost, setGhost] = useState(true);
  const [pos, setPos] = useState(50);
  const sheet = useRef<HTMLDivElement>(null);
  const summary = page.status === "changed" ? `${page.boxes.length} changed region${page.boxes.length === 1 ? "" : "s"} · ${pct(page.ratio)} of the page` : page.status === "same" ? "No visible difference" : page.status === "added" ? "New page" : "Page no longer exists";

  const drag = (e: React.PointerEvent) => {
    const el = sheet.current;
    if (!el) return;
    const set = (x: number) => { const r = el.getBoundingClientRect(); setPos(Math.max(0, Math.min(100, ((x - r.left) / r.width) * 100))); };
    set(e.clientX);
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => set(ev.clientX);
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  return (
    <div className={`pdetail pdetail--${mode}`}>
      <div className="pdetail__head">
        <strong>Page {page.index + 1}</strong>
        <span className={`pbadge pbadge--${page.status}`}>{STATUS_LABEL[page.status]}</span>
        <span className="pdetail__summary tnum">{summary}</span>
        {mode === "overlay" && page.a && page.b && (
          <label className="pdetail__check"><input type="checkbox" checked={ghost} onChange={(e) => setGhost(e.target.checked)} /> Show saved page underneath</label>
        )}
      </div>
      <div className="pdetail__body">
        {mode === "side" && (
          <div className="pdetail__pair">
            <Frame page={page} label={labelA}><Img page={page} side="a" /><Boxes page={page} /></Frame>
            <Frame page={page} label={labelB}><Img page={page} side="b" /><Boxes page={page} /></Frame>
          </div>
        )}
        {mode === "overlay" && (
          <Frame page={page} label={labelB}>
            {ghost && page.a && page.b && <div className="pframe__ghost"><Img page={page} side="a" /></div>}
            <div className={ghost && page.a ? "pframe__top" : undefined}><Img page={page} side="b" /></div>
            <Boxes page={page} />
          </Frame>
        )}
        {mode === "swipe" && (
          <figure className="pframe">
            <figcaption className="pframe__label pframe__label--split"><span>{labelA}</span><span>{labelB}</span></figcaption>
            <div ref={sheet} className="pframe__sheet pframe__sheet--swipe" style={{ aspectRatio: `${page.width} / ${page.height}` }} onPointerDown={drag}>
              <div className="pframe__layer"><Img page={page} side="a" /></div>
              <div className="pframe__layer" style={{ clipPath: `inset(0 0 0 ${pos}%)` }}><Img page={page} side="b" /></div>
              <div className="pframe__divider" style={{ left: `${pos}%` }} aria-hidden="true"><span /></div>
            </div>
            <input className="pframe__range" type="range" min={0} max={100} step={1} value={pos} onChange={(e) => setPos(Number(e.target.value))} aria-label="Swipe between the saved and the newer page" />
          </figure>
        )}
      </div>
    </div>
  );
}
