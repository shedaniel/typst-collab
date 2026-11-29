import { useEffect, useMemo, useRef, useState } from "react";
import { Omega, Wand2 } from "lucide-react";
import { Tip } from "~/ui/Tooltip";
import { toast } from "~/lib/toasts";
import { editorBridge } from "~/features/editor/bridge";
import { applySource, useToolDialog } from "~/features/editor/toolbar/dialogStore";
import { buildEquation, type EquationData } from "~/features/editor/toolbar/constructs";
import { detectLatex, latexMathToTypst, preloadLatex, unwrapMath } from "./latex";
import { useMathPreview } from "./snippetPreview";
import { SymbolPicker } from "./SymbolPicker";
import { templateToSource, type PaletteItem } from "./catalog";
import "./math.css";

/** Equation dialog: Typst math source, LaTeX conversion (the shared converter), symbols, and a rendered preview. */
export function EquationForm() {
  const { found, selection, close } = useToolDialog();
  const f = found?.data as EquationData | undefined;
  // a label right after the equation (`$ … $ <eq:x>`) is edited together with it
  const existingLabel = useMemo(() => {
    const v = editorBridge.view;
    if (!found || !v) return null;
    const m = /^\s*<([A-Za-z][\w:.-]*)>/.exec(v.state.sliceDoc(found.to, Math.min(v.state.doc.length, found.to + 120)));
    return m ? { name: m[1]!, len: m[0].length } : null;
  }, [found]);
  const [src, setSrc] = useState(f?.source ?? selection);
  const [block, setBlock] = useState(f?.block ?? true);
  const [label, setLabel] = useState(existingLabel?.name ?? "");
  const [symbols, setSymbols] = useState(false);
  const [converting, setConverting] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const latex = useMemo(() => (src.trim() ? detectLatex(src) : null), [src]);
  const preview = useMathPreview(src.trim() ? src : null, { display: block, delay: 260 });
  const [stale, setStale] = useState(false);
  useEffect(() => { setStale(true); }, [src, block]);
  useEffect(() => { if (preview.state !== "loading") setStale(false); }, [preview]);
  useEffect(() => { if (latex) void preloadLatex(); }, [latex]);

  const convert = async () => {
    setConverting(true);
    try {
      const body = unwrapMath(src.trim());
      const r = await latexMathToTypst(body?.body ?? src);
      if (r.error) { toast.error("Couldn’t convert this LaTeX", r.error); return; }
      setSrc(r.typst);
      if (body) setBlock(body.display);
      if (r.label && !label) setLabel(r.label);
    } finally { setConverting(false); }
  };

  const insertAtCaret = (text: string) => {
    const el = area.current;
    const a = el?.selectionStart ?? src.length, b = el?.selectionEnd ?? a;
    const before = src.slice(0, a), after = src.slice(b);
    const pad = (s: string) => (/[\w)\]]$/.test(before) && /^[\w#"]/.test(s) ? " " : "") + s + (/^[\w(]/.test(after) ? " " : "");
    const field = /\$\{([^}]*)\}/.exec(text);
    const plain = pad(templateToSource(text));
    setSrc(before + plain + after);
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      if (field) {
        const at = a + plain.indexOf(templateToSource(text)) + templateToSource(text.slice(0, field.index)).length;
        el.setSelectionRange(at, at + field[1]!.length);
      } else el.setSelectionRange(a + plain.length, a + plain.length);
    });
  };
  const onPick = (item: PaletteItem, asChar?: boolean) => insertAtCaret(asChar && item.char ? item.char : item.math);

  const code = buildEquation({ source: src, block }) + (label ? ` <${label}>` : "");
  const valid = !!src.trim() && (!label || /^[A-Za-z][\w:.-]*$/.test(label));
  const submit = () => {
    if (!valid) return;
    const target = found && existingLabel ? { ...found, to: found.to + existingLabel.len } : found;
    applySource(code, target);
    close();
  };

  return (
    <form className="td" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <div className="td__fields">
        <div className="td__row td__row--wrap">
          <div className="segmented" role="group" aria-label="Placement">
            <button type="button" aria-pressed={block} onClick={() => setBlock(true)}>Display</button>
            <button type="button" aria-pressed={!block} onClick={() => setBlock(false)}>Inline</button>
          </div>
          <span style={{ flex: 1 }} />
          <Tip label="Symbol palette" desc="Greek, operators, arrows, structures, matrices…">
            <button type="button" className={`btn btn--sm${symbols ? " is-on" : ""}`} aria-pressed={symbols} onClick={() => setSymbols((s) => !s)}><Omega size={14} /> Symbols</button>
          </Tip>
          <Tip label="Convert from LaTeX" desc="Turns \frac, \alpha, environments … into Typst math">
            <button type="button" className={`btn btn--sm${converting ? " is-busy" : ""}`} onMouseEnter={() => void preloadLatex()} onClick={() => void convert()} disabled={!src.trim()}><Wand2 size={14} /> From LaTeX</button>
          </Tip>
        </div>
        {latex && !converting && (
          <div className="eqf__hint" role="status">This looks like LaTeX.<button type="button" className="btn btn--sm" onClick={() => void convert()}>Convert to Typst</button></div>
        )}
        <label className="field">
          <span className="field__label">Equation (Typst math)</span>
          <textarea
            ref={area} className="input td__area td__mono" value={src} onChange={(e) => setSrc(e.target.value)} rows={3} autoFocus spellCheck={false}
            placeholder="x = (-b plus.minus sqrt(b^2 - 4 a c)) / (2 a)"
            onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); } }}
          />
        </label>
        {symbols && (
          <div className="eqf__symbols">
            <SymbolPicker compact inMath onPick={(item, o) => onPick(item, o.asChar)} onTemplate={(t) => insertAtCaret(t)} onEscape={() => setSymbols(false)} />
          </div>
        )}
        <div className="td__preview">
          <div className="td__preview-label">Preview</div>
          <div className={`eqp${stale && preview.state === "ok" ? " is-stale" : ""}`} aria-live="polite">
            {preview.state === "ok" && <img src={preview.url} alt="Rendered equation" style={{ width: preview.width }} />}
            {preview.state === "idle" && <span className="eqp__msg">Type an equation to see it rendered.</span>}
            {preview.state === "loading" && <span className="spinner" aria-label="Rendering" />}
            {preview.state === "error" && <span className="eqp__msg eqp__msg--error">{preview.message}</span>}
            {preview.state === "unavailable" && <span className="eqp__msg">{preview.message}</span>}
          </div>
        </div>
        <label className="field">
          <span className="field__label">Label <span className="field__hint">· optional, to reference it with @label</span></span>
          <input className="input td__mono" value={label} onChange={(e) => setLabel(e.target.value.replace(/\s/g, "-"))} placeholder="eq:energy" spellCheck={false} aria-invalid={!!label && !/^[A-Za-z][\w:.-]*$/.test(label)} />
        </label>
      </div>
      <div className="td__preview"><div className="td__preview-label">Typst</div><pre className="td__code" aria-label="Resulting source"><code>{code}</code></pre></div>
      <div className="td__foot">
        <button type="button" className="btn" onClick={close}>Cancel</button>
        <button type="submit" className="btn btn--primary" disabled={!valid}>{found ? "Apply" : "Insert"}</button>
      </div>
    </form>
  );
}
