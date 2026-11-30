import { useMemo } from "react";
import { AlertCircle, AlertTriangle, CheckCircle2, Upload, X } from "lucide-react";
import { basename } from "@typst-collab/shared";
import { useDiagnostics } from "./store";
import { useWorkspace } from "~/features/workspace/store";
import { useLsp } from "~/features/editor/lsp/store";
import { usePreview } from "~/features/preview/store";
import { useUi } from "~/lib/uiStore";
import { useSpellRuntime } from "~/features/spell/store";
import { Tip } from "~/ui/Tooltip";
import { missingAssetOf } from "~/features/preview/fileErrors";
import { reuploadAsset, useMissingAssets } from "~/features/assets/missing";
import "./problems.css";

export type PanelView = "problems" | "references" | "spelling";

export function ProblemsPanel({ view, onView }: { view: PanelView; onView(v: PanelView): void }) {
  const diagnostics = useDiagnostics();
  const references = useLsp((s) => s.references);
  const goto = useWorkspace((s) => s.goto);
  const setUi = useUi((s) => s.set);
  const phase = usePreview((s) => s.phase);
  const lspCapped = useLsp((s) => s.capped);
  const lspBusy = useLsp((s) => s.busy);
  const lspRetry = useLsp((s) => s.retry);
  const errors = diagnostics.filter((d) => d.severity === "error").length;
  const spelling = useSpellRuntime((s) => s.items);
  const active = useWorkspace((s) => s.active);
  const projectId = useMissingAssets((s) => s.projectId);
  const busy = useMissingAssets((s) => s.busy);

  const groups = useMemo(() => {
    const m = new Map<string, typeof diagnostics>();
    for (const d of diagnostics) m.set(d.file ?? "(project)", [...(m.get(d.file ?? "(project)") ?? []), d]);
    return [...m.entries()];
  }, [diagnostics]);

  return (
    <section className="problems" aria-label="Panel">
      <div className="problems__head">
        <div className="segmented" role="tablist">
          <button type="button" role="tab" aria-selected={view === "problems"} onClick={() => onView("problems")}>Problems{diagnostics.length > 0 && <span className={`badge ${errors ? "badge--error" : "badge--warn"}`}>{diagnostics.length}</span>}</button>
          <button type="button" role="tab" aria-selected={view === "spelling"} onClick={() => onView("spelling")}>Spelling{spelling.length > 0 && <span className="badge">{spelling.length}</span>}</button>
          {references && <button type="button" role="tab" aria-selected={view === "references"} onClick={() => onView("references")}>References<span className="badge">{references.hits.length}</span></button>}
        </div>
        <button type="button" className="icon-btn icon-btn--sm" aria-label="Close panel" onClick={() => setUi("panelOpen", false)}><X size={15} /></button>
      </div>
      <div className="problems__body">
        {view === "problems" && lspBusy && <div className="problems__ok" role="status"><AlertTriangle size={16} aria-hidden="true" /> Too many editor language sessions on this server, try again shortly. Language-server checks are paused; the document still compiles. {lspRetry && <button type="button" className="btn btn--sm" onClick={lspRetry}>Retry</button>}</div>}
        {view === "problems" && lspCapped && <div className="problems__ok" role="status"><AlertTriangle size={16} aria-hidden="true" /> Too many editor sessions: close a tab. Language-server checks are paused; the document still compiles.</div>}
        {view === "problems" && (
          diagnostics.length === 0 ? (
            <div className="problems__ok"><CheckCircle2 size={16} aria-hidden="true" /> {phase === "booting" || phase === "compiling" ? "Checking…" : "No problems. The document compiles cleanly."}</div>
          ) : groups.map(([file, list]) => (
            <div key={file} className="problems__group">
              <div className="problems__file" title={file}>{basename(file)}<span className="problems__dir">{file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : ""}</span></div>
              {list.map((d, i) => (
                <div key={i} className="problem-row">
                <Tip label={`${d.file ?? "project"}:${d.line}:${d.column}`} desc={[d.message, ...(d.hints ?? []).map((h) => `hint: ${h}`)].join("\n")} side="top">
                <button
                  type="button" className={`problem problem--${d.severity}`} disabled={!d.file}
                  onClick={() => d.file && goto({ path: d.file, line: d.line, column: d.column, endLine: d.endLine, endColumn: d.endColumn })}
                >
                  {d.severity === "error" ? <AlertCircle size={14} aria-label="Error" /> : <AlertTriangle size={14} aria-label="Warning" />}
                  <span className="problem__msg">{d.message}{d.hints?.map((h, k) => <span key={k} className="problem__hint">hint: {h}</span>)}</span>
                  <span className="problem__loc tnum">{d.line}:{d.column}</span>
                </button>
                </Tip>
                {(() => {
                  const asset = missingAssetOf(d.message);
                  return asset && projectId ? (
                    <button type="button" className="btn btn--sm problem__action" disabled={busy.has(asset)} onClick={() => reuploadAsset(projectId, asset)}><Upload size={13} aria-hidden="true" /> Re-upload</button>
                  ) : null;
                })()}
                </div>
              ))}
            </div>
          ))
        )}
        {view === "spelling" && (
          spelling.length === 0 ? <div className="problems__ok"><CheckCircle2 size={16} aria-hidden="true" /> No spelling or writing issues in this file.</div> : (
            <div className="problems__group">
              <div className="problems__file">{active ? basename(active) : "File"} <span className="problems__dir">{spelling.filter((i) => i.kind === "spelling").length} misspelled · {spelling.filter((i) => i.kind !== "spelling").length} writing</span></div>
              {spelling.map((m, i) => (
                <button key={i} type="button" className="problem" disabled={!active} onClick={() => active && goto({ path: active, line: m.line, column: 1 })}>
                  <span className={`problem__spell problem__spell--${m.kind}`} aria-hidden="true" />
                  <span className="problem__msg">{m.kind === "spelling" ? <>“{m.word}”</> : m.kind === "repeat" ? <>Repeated word “{m.word}”</> : <>Extra space</>}</span>
                  <span className="problem__loc tnum">{m.line}</span>
                </button>
              ))}
            </div>
          )
        )}
        {view === "references" && references && (
          <div className="problems__group">
            <div className="problems__file">References to “{references.query}”</div>
            {references.hits.map((h, i) => (
              <button key={i} type="button" className="problem" onClick={() => goto({ path: h.path, line: h.line, column: h.column })}>
                <span className="problem__ref-path">{basename(h.path)}</span>
                <span className="problem__msg problem__msg--code">{h.text}</span>
                <span className="problem__loc tnum">{h.line}:{h.column}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
