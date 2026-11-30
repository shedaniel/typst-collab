import { useEffect, useId, useMemo, useRef, useState } from "react";
import { AlertTriangle, Copy, Download, FileCode2, FileImage, FileText, Info } from "lucide-react";
import { Dialog } from "~/ui/Dialog";
import { Tip } from "~/ui/Tooltip";
import { api, type ExportCapabilities } from "~/lib/api";
import { downloadBlob } from "~/lib/download";
import { formatBytes } from "~/lib/time";
import { toast } from "~/lib/toasts";
import { usePreview } from "~/features/preview/store";
import { estimatePngBytes, exportFileName, fetchExport } from "./exportActions";
import { closedRanges, parsePageRange, rangeSlug } from "./pageRange";
import { PPI_MAX, PPI_MIN, readPrefs, writePrefs, type ExportFormat, type ExportPrefs } from "./prefs";
import { GROUP_LABEL, standardInfo, tagState, type StandardGroup } from "./standards";
import "./export.css";

const FORMATS: { id: ExportFormat; label: string; icon: React.ReactNode; blurb: string }[] = [
  { id: "pdf", label: "PDF", icon: <FileText size={14} />, blurb: "Compiled on the server, fonts embedded." },
  { id: "png", label: "PNG", icon: <FileImage size={14} />, blurb: "One image per page, in a ZIP." },
  { id: "svg", label: "SVG", icon: <FileCode2 size={14} />, blurb: "Vector graphics, one file per page, in a ZIP." },
];
const PPI_PRESETS = [{ v: 72, label: "Screen" }, { v: 144, label: "Retina" }, { v: 300, label: "Print" }];

interface Job { label: string; abort: AbortController }

const base = (id: string) => `/api/projects/${id}`;
const isAbort = (e: unknown) => e instanceof DOMException && e.name === "AbortError";
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function ExportDialog({ open, onClose, projectId, projectName }: { open: boolean; onClose(): void; projectId: string; projectName: string }) {
  const [prefs, setPrefs] = useState<ExportPrefs>(() => readPrefs(projectId));
  const [caps, setCaps] = useState<ExportCapabilities | null>(null);
  const [capsError, setCapsError] = useState<string | null>(null);
  const [capsTry, setCapsTry] = useState(0);
  const [job, setJob] = useState<Job | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pageCount = usePreview((s) => s.pages);
  const page = usePreview((s) => s.page);
  const hasDoc = usePreview((s) => s.hasDocument);
  const ids = { pages: useId(), std: useId(), tag: useId(), ppi: useId() };
  const jobRef = useRef<Job | null>(null);
  jobRef.current = job;

  useEffect(() => { setPrefs(readPrefs(projectId)); }, [projectId]);
  useEffect(() => { if (open) writePrefs(projectId, prefs); }, [open, projectId, prefs]);
  useEffect(() => {
    if (!open || caps) return;
    let live = true;
    setCapsError(null);
    api.exportOptions(projectId).then((c) => live && setCaps(c), (e) => live && setCapsError(errText(e)));
    return () => { live = false; };
  }, [open, projectId, caps, capsTry]);
  // closing the dialog cancels whatever is running
  useEffect(() => { if (!open) { jobRef.current?.abort.abort(); setJob(null); setError(null); } }, [open]);

  const patch = (p: Partial<ExportPrefs>) => { setPrefs((s) => ({ ...s, ...p })); setError(null); };

  const range = useMemo(() => parsePageRange(prefs.pages, pageCount), [prefs.pages, pageCount]);
  const hasRange = range.ok && !range.empty;
  const standard = prefs.standard && caps?.standards.includes(prefs.standard) ? prefs.standard : null;
  const tags = tagState({ standard, hasRange, wantTagged: prefs.tagged, supportsTags: caps?.supportsTags ?? true });
  const rangeBlocked = hasRange && prefs.format === "pdf" && caps !== null && !caps.supportsPages;
  const selected = range.ok ? (range.empty ? pageCount : range.pages?.length ?? 0) : 0;

  const groups = useMemo(() => {
    const out = new Map<StandardGroup, string[]>();
    for (const s of caps?.standards ?? []) { const g = standardInfo(s).group; out.set(g, [...(out.get(g) ?? []), s]); }
    return [...out.entries()];
  }, [caps]);

  /** Run one export; downloads the result and remembers its size. */
  async function run(label: string, url: string, file: string, format: ExportFormat | null, init?: RequestInit) {
    jobRef.current?.abort.abort();
    const j: Job = { label, abort: new AbortController() };
    setJob(j); setError(null);
    try {
      const blob = await fetchExport(url, j.abort.signal, init);
      downloadBlob(blob, file);
      if (format) setPrefs((s) => ({ ...s, lastSize: { ...s.lastSize, [format]: blob.size } }));
      toast.success("Export ready", `${file} · ${formatBytes(blob.size)}`);
    } catch (e) {
      if (!isAbort(e)) setError(errText(e));
    } finally {
      setJob((cur) => (cur === j ? null : cur));
    }
  }

  /** Pages for PNG/SVG as closed ranges (the server can't expand "8-" for images). */
  const imagePages = (): string | null => {
    if (!range.ok || range.empty) return null;
    return range.pages ? closedRanges(range.pages) : range.normalized;
  };

  const exportMain = () => {
    if (!range.ok) return;
    const suffix = range.empty ? undefined : rangeSlug(range.normalized);
    if (prefs.format === "pdf") {
      const q = new URLSearchParams();
      if (standard) q.set("standard", standard);
      if (!range.empty) q.set("pages", range.normalized);
      if (tags.param === false) q.set("tagged", "0");
      return void run("Compiling PDF", `${base(projectId)}/export.pdf${q.size ? `?${q}` : ""}`, exportFileName(projectName, "pdf", suffix), "pdf");
    }
    const pages = imagePages();
    const single = range.ok && !range.empty && range.pages?.length === 1 ? range.pages[0]! : pageCount === 1 && range.empty ? 1 : null;
    if (single !== null) return exportPage(prefs.format, single);
    const q = new URLSearchParams();
    if (prefs.format === "png") q.set("ppi", String(prefs.ppi));
    if (pages) q.set("pages", pages);
    void run(`Rendering ${prefs.format.toUpperCase()}`, `${base(projectId)}/export.${prefs.format}.zip?${q}`, exportFileName(projectName, "zip", [prefs.format, suffix].filter(Boolean).join("-")), prefs.format);
  };

  const pngUrl = (n: number) => `${base(projectId)}/pages/${n}.png?ppi=${prefs.ppi}`;
  const svgInit = (n: number): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ format: "svg", pages: [n] }) });

  function exportPage(format: "png" | "svg", n: number) {
    const file = exportFileName(projectName, format, `page-${n}`);
    if (format === "png") void run(`Rendering page ${n}`, pngUrl(n), file, null);
    else void run(`Rendering page ${n}`, `${base(projectId)}/compile`, file, null, svgInit(n));
  }

  async function copyPage(format: "png" | "svg", n: number) {
    jobRef.current?.abort.abort();
    const j: Job = { label: `Copying page ${n}`, abort: new AbortController() };
    setJob(j); setError(null);
    try {
      if (format === "png") {
        if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) throw new Error("This browser can’t copy images. Use Download instead.");
        // pass a promise so the copy keeps the click's user activation while the server renders
        const blob = fetchExport(pngUrl(n), j.abort.signal).then((b) => (b.type === "image/png" ? b : new Blob([b], { type: "image/png" })));
        await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
        toast.success(`Page ${n} copied`, "Paste it as an image anywhere.");
      } else {
        const text = await (await fetchExport(`${base(projectId)}/compile`, j.abort.signal, svgInit(n))).text();
        await navigator.clipboard.writeText(text);
        toast.success(`Page ${n} copied as SVG markup`);
      }
    } catch (e) {
      if (!isAbort(e)) setError(e instanceof DOMException && e.name === "NotAllowedError" ? "The browser blocked clipboard access. Allow it, or use Download." : errText(e));
    } finally {
      setJob((cur) => (cur === j ? null : cur));
    }
  }

  const blocked = !range.ok ? "Fix the page range first." : rangeBlocked ? "This server’s Typst can’t export a page selection." : prefs.format === "pdf" ? tags.conflict : null;
  const fmt = FORMATS.find((f) => f.id === prefs.format)!;
  const actionLabel = prefs.format === "pdf" ? "Export PDF" : selected === 1 ? `Export ${fmt.label}` : `Export ${fmt.label} ZIP`;

  const hint = (() => {
    if (prefs.format === "png" && selected > 0) {
      const e = estimatePngBytes(selected, prefs.ppi);
      return `Roughly ${formatBytes(Math.round(e.low))}–${formatBytes(Math.round(e.high))} for ${selected} ${selected === 1 ? "page" : "pages"} (estimate)`;
    }
    const last = prefs.lastSize[prefs.format];
    return last ? `Last ${fmt.label} export here: ${formatBytes(last)}` : null;
  })();

  return (
    <Dialog
      open={open} onClose={onClose} width={560} title="Export"
      description={`${projectName} · ${pageCount ? `${pageCount} ${pageCount === 1 ? "page" : "pages"}` : "page count unknown until the preview renders"}`}
      footer={
        <div className="xp__foot">
          <div className="xp__status" role="status" aria-live="polite">
            {job ? <span className="xp__busy"><span className="spinner" />{job.label}…</span>
              : error ? <span className="xp__error"><AlertTriangle size={14} aria-hidden="true" />{error}</span>
              : blocked ? <span className="xp__warn">Resolve the highlighted issue to export.</span>
              : hint && <span className="xp__hint tnum">{hint}</span>}
          </div>
          {job ? <button type="button" className="btn" onClick={() => job.abort.abort()}>Cancel</button> : <button type="button" className="btn btn--ghost" onClick={onClose}>Close</button>}
          <button type="button" className={`btn btn--primary${job ? " is-busy" : ""}`} disabled={!!blocked || !!job} onClick={exportMain}><Download size={14} /> {actionLabel}</button>
        </div>
      }
    >
      <div className="segmented xp__formats" role="tablist" aria-label="Format">
        {FORMATS.map((f) => (
          <button key={f.id} type="button" role="tab" aria-selected={prefs.format === f.id} onClick={() => patch({ format: f.id })}
            onKeyDown={(e) => {
              if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
              e.preventDefault();
              const i = FORMATS.findIndex((x) => x.id === prefs.format), next = FORMATS[(i + (e.key === "ArrowRight" ? 1 : FORMATS.length - 1)) % FORMATS.length]!;
              patch({ format: next.id });
              (e.currentTarget.parentElement?.children[FORMATS.indexOf(next)] as HTMLElement | undefined)?.focus();
            }}
            tabIndex={prefs.format === f.id ? 0 : -1}
          >{f.icon}{f.label}</button>
        ))}
      </div>
      <p className="xp__blurb">{fmt.blurb}</p>

      <div className="field">
        <label className="field__label" htmlFor={ids.pages}>Pages</label>
        <div className="xp__pages">
          <input
            id={ids.pages} className="input tnum" value={prefs.pages} onChange={(e) => patch({ pages: e.target.value })}
            placeholder={pageCount ? `All ${pageCount} pages` : "All pages"} spellCheck={false} autoComplete="off"
            aria-invalid={!range.ok} aria-describedby={`${ids.pages}-hint`}
          />
          <button type="button" className="btn btn--sm" aria-pressed={range.ok && range.empty} onClick={() => patch({ pages: "" })}>All</button>
          <Tip label={`Only page ${page}`} desc="The page shown in the preview"><button type="button" className="btn btn--sm" disabled={!hasDoc} onClick={() => patch({ pages: String(page) })}>Current</button></Tip>
        </div>
        <p id={`${ids.pages}-hint`} className={range.ok ? "field__hint" : "field__error"}>
          {!range.ok ? range.error : range.empty ? "Leave empty for the whole document, or write e.g. 1-3, 5, 8-" : `${range.pages ? `${range.pages.length} ${range.pages.length === 1 ? "page" : "pages"}` : "Pages"} ${range.normalized.replace(/,/g, ", ")}${/-(,|$)/.test(range.normalized) ? " (8- means to the end)" : ""}`}
        </p>
      </div>

      {prefs.format === "pdf" && (
        <>
          <div className="field">
            <label className="field__label" htmlFor={ids.std}>Standard</label>
            <select id={ids.std} className="input xp__select" value={standard ?? ""} disabled={!caps} onChange={(e) => patch({ standard: e.target.value })} aria-describedby={`${ids.std}-desc`}>
              <option value="">Default (PDF 1.7)</option>
              {groups.map(([g, list]) => (
                <optgroup key={g} label={GROUP_LABEL[g]}>{list.map((s) => <option key={s} value={s}>{standardInfo(s).label}</option>)}</optgroup>
              ))}
            </select>
            <p id={`${ids.std}-desc`} className="field__hint">
              {capsError ? <>Couldn’t load the server’s options ({capsError}); the default PDF still works. <button type="button" className="link-btn" onClick={() => setCapsTry((n) => n + 1)}>Retry</button></> : !caps ? "Asking the server what its Typst supports…" : standard ? standardInfo(standard).desc : "Typst’s default; universally supported. Pick PDF/A for archiving or PDF/UA for accessibility."}
            </p>
          </div>

          <div className={`xp__toggle${tags.disabled ? " is-locked" : ""}`}>
            <input id={ids.tag} type="checkbox" role="switch" className="switch" checked={tags.checked} disabled={tags.disabled} onChange={(e) => patch({ tagged: e.target.checked })} aria-describedby={`${ids.tag}-note`} />
            <label htmlFor={ids.tag} className="xp__toggle-text">
              <span className="xp__toggle-title">Tagged PDF</span>
              <span id={`${ids.tag}-note`} className="field__hint">{tags.note ?? "Adds document structure for screen readers, reflow and copy-paste. Recommended."}</span>
            </label>
            <Tip label="Why can’t a page selection be tagged?" desc={"Tags describe the whole document’s structure.\nTypst only writes them when exporting every page."}>
              <button type="button" className="icon-btn icon-btn--sm" aria-label="About tagged PDFs"><Info size={14} /></button>
            </Tip>
          </div>
          {tags.conflict && <p className="xp__conflict" role="alert"><AlertTriangle size={14} aria-hidden="true" />{tags.conflict}</p>}
        </>
      )}

      {prefs.format === "png" && (
        <div className="field">
          <div className="xp__ppi-head">
            <label className="field__label" htmlFor={ids.ppi}>Resolution</label>
            <span className="xp__ppi-val tnum">{prefs.ppi} ppi</span>
          </div>
          <input id={ids.ppi} type="range" className="xp__range" min={PPI_MIN} max={PPI_MAX} step={1} value={prefs.ppi} onChange={(e) => patch({ ppi: Number(e.target.value) })} aria-valuetext={`${prefs.ppi} pixels per inch`} />
          <div className="xp__presets">
            {PPI_PRESETS.map((p) => (
              <button key={p.v} type="button" className="btn btn--sm btn--ghost" aria-pressed={prefs.ppi === p.v} onClick={() => patch({ ppi: p.v })}>{p.label} <span className="tnum">{p.v}</span></button>
            ))}
          </div>
        </div>
      )}

      {prefs.format !== "pdf" && (
        <div className="xp__page">
          <span className="xp__page-label">Page {page} only</span>
          <div className="xp__page-actions">
            <button type="button" className="btn btn--sm" disabled={!hasDoc || !!job} onClick={() => exportPage(prefs.format as "png" | "svg", page)}><Download size={13} /> Download {fmt.label}</button>
            <Tip label={prefs.format === "png" ? "Copy as image" : "Copy SVG markup"} desc={prefs.format === "png" ? `${prefs.ppi} ppi` : "Paste into a vector editor or HTML"}>
              <button type="button" className="btn btn--sm" disabled={!hasDoc || !!job} onClick={() => void copyPage(prefs.format as "png" | "svg", page)}><Copy size={13} /> Copy</button>
            </Tip>
          </div>
        </div>
      )}
    </Dialog>
  );
}
