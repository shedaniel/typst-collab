import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Clock, Grid3x3, Search, Star, Braces } from "lucide-react";
import { Tip } from "~/ui/Tooltip";
import { formatShortcut } from "~/lib/platform";
import { CATEGORIES, allItems, buildCases, buildMatrix, itemById, searchItems, templateToSource, type CategoryId, type MatrixDelim, type PaletteItem } from "./catalog";
import { usePalette } from "./paletteStore";
import { useMathPreview } from "./snippetPreview";
import "./math.css";

type Tab = CategoryId | "recent" | "favourites";

export interface PickOptions { asChar?: boolean; close?: boolean }

interface Props {
  onPick(item: PaletteItem, opts: PickOptions): void;
  /** builder output (matrix / cases), a snippet template in math syntax */
  onTemplate(template: string, opts: PickOptions): void;
  /** where the pick lands, for the detail line */
  inMath: boolean;
  autoFocus?: boolean;
  initial?: string | null;
  /** smaller grid for the equation dialog */
  compact?: boolean;
  onEscape?(): void;
}

const TILE = 38;

/** Searchable symbol grid with categories, recent + favourites, a detail line with a rendered glyph, and builders. */
export function SymbolPicker({ onPick, onTemplate, inMath, autoFocus, initial, compact, onEscape }: Props) {
  const { recent, favourites, toggleFavourite, used } = usePalette();
  const [q, setQ] = useState("");
  const [tab, setTab] = useState<Tab>(() => (initial as Tab) ?? (recent.length ? "recent" : "structures"));
  const [active, setActive] = useState(0);
  const [hover, setHover] = useState<PaletteItem | null>(null);
  const [builder, setBuilder] = useState<"matrix" | "cases" | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => { if (autoFocus) requestAnimationFrame(() => input.current?.focus({ preventScroll: true })); }, [autoFocus]);

  const items: PaletteItem[] = useMemo(() => {
    if (q.trim()) return searchItems(q);
    if (tab === "recent") return recent.map(itemById).filter((x): x is PaletteItem => !!x);
    if (tab === "favourites") return favourites.map(itemById).filter((x): x is PaletteItem => !!x);
    return allItems().filter((i) => i.category === tab);
  }, [q, tab, recent, favourites]);

  useEffect(() => { setActive(0); setHover(null); grid.current?.scrollTo({ top: 0 }); }, [q, tab]);
  const current = hover ?? items[active] ?? null;

  const pick = (item: PaletteItem, opts: PickOptions) => { used(item.id); onPick(item, opts); };

  const cols = () => Math.max(1, Math.floor((grid.current?.clientWidth ?? 320) / (TILE + 4)));
  const move = (d: number) => {
    if (!items.length) return;
    const next = Math.max(0, Math.min(items.length - 1, active + d));
    setActive(next); setHover(null);
    grid.current?.querySelector<HTMLElement>(`[data-i="${next}"]`)?.scrollIntoView({ block: "nearest" });
  };
  const tabs: Tab[] = ["recent", "favourites", ...CATEGORIES.map((c) => c.id)];
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); move(cols()); }
    else if (e.key === "ArrowUp") { e.preventDefault(); move(-cols()); }
    else if (e.key === "ArrowRight" && !q && !e.altKey) { e.preventDefault(); move(1); }
    else if (e.key === "ArrowLeft" && !q && !e.altKey) { e.preventDefault(); move(-1); }
    else if ((e.key === "ArrowRight" || e.key === "ArrowLeft") && e.altKey) {
      e.preventDefault(); setQ("");
      const i = tabs.indexOf(tab);
      setTab(tabs[(i + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length]!);
    }
    else if (e.key === "Enter") { e.preventDefault(); const it = items[active]; if (it) pick(it, { asChar: e.shiftKey, close: !(e.metaKey || e.ctrlKey) }); }
    else if (e.key === "Escape") { if (builder) { e.stopPropagation(); setBuilder(null); } else if (q) { e.stopPropagation(); setQ(""); } else onEscape?.(); }
  };

  const catLabel = (t: Tab) => (t === "recent" ? "Recent" : t === "favourites" ? "Favourites" : CATEGORIES.find((c) => c.id === t)!.label);
  const fav = current ? favourites.includes(current.id) : false;

  return (
    <div className={`symp${compact ? " symp--compact" : ""}`} onKeyDown={onKeyDown}>
      <div className="symp__search">
        <Search size={14} aria-hidden="true" />
        <input
          ref={input} className="symp__input" value={q} onChange={(e) => setQ(e.target.value)} spellCheck={false}
          placeholder="Search symbols: alpha, \leq, arrow, ∞, smile…" aria-label="Search symbols"
          role="combobox" aria-expanded="true" aria-controls="symp-grid" aria-activedescendant={items[active] ? `symp-${active}` : undefined}
        />
      </div>
      {!q && (
        <div className="symp__tabs" role="tablist" aria-label="Symbol categories">
          {tabs.map((t) => {
            const c = CATEGORIES.find((x) => x.id === t);
            return (
              <button key={t} type="button" role="tab" aria-selected={tab === t} className="symp__tab" onMouseDown={(e) => e.preventDefault()} onClick={() => { setTab(t); setBuilder(null); }}>
                {t === "recent" ? <Clock size={13} aria-hidden="true" /> : t === "favourites" ? <Star size={13} aria-hidden="true" /> : <span className="symp__tab-glyph" aria-hidden="true">{c!.glyph}</span>}
                <span>{catLabel(t)}</span>
              </button>
            );
          })}
        </div>
      )}
      {!q && tab === "structures" && (
        <div className="symp__builders">
          <button type="button" className={`btn btn--sm${builder === "matrix" ? " is-on" : ""}`} onClick={() => setBuilder(builder === "matrix" ? null : "matrix")}><Grid3x3 size={13} /> Matrix builder</button>
          <button type="button" className={`btn btn--sm${builder === "cases" ? " is-on" : ""}`} onClick={() => setBuilder(builder === "cases" ? null : "cases")}><Braces size={13} /> Cases builder</button>
        </div>
      )}
      {builder === "matrix" && <MatrixBuilder onInsert={(t) => onTemplate(t, { close: true })} />}
      {builder === "cases" && <CasesBuilder onInsert={(t) => onTemplate(t, { close: true })} />}
      {!builder && (
        <div ref={grid} id="symp-grid" className="symp__grid" role="listbox" aria-label={q ? "Search results" : catLabel(tab)} onMouseLeave={() => setHover(null)}>
          {items.length === 0 && (
            <p className="symp__empty">
              {q ? <>Nothing matches “{q}”.</> : tab === "recent" ? "Symbols you insert show up here." : tab === "favourites" ? <>Star a symbol to keep it here.</> : "Empty."}
            </p>
          )}
          {items.map((it, i) => (
            <button
              key={it.id} id={`symp-${i}`} data-i={i} type="button" role="option" aria-selected={i === active} tabIndex={-1}
              className={`symp__tile${it.kind === "template" ? " symp__tile--tpl" : ""}${it.kind === "emoji" ? " symp__tile--emoji" : ""}${i === active ? " is-active" : ""}`}
              aria-label={`${it.name} (${it.code})`}
              onMouseDown={(e) => e.preventDefault()}
              onMouseMove={() => { if (hover !== it) setHover(it); }}
              onClick={(e) => { setActive(i); pick(it, { asChar: e.shiftKey, close: false }); }}
            >{it.glyph}</button>
          ))}
        </div>
      )}
      <div className="symp__detail" aria-live="polite">
        {current && !builder ? (
          <>
            <Glyph item={current} />
            <div className="symp__meta">
              <div className="symp__name">{current.name}{current.latex && <span className="symp__latex">{current.latex.split(" ")[0]}</span>}</div>
              <code className="symp__code">{(inMath ? templateToSource(current.math) : templateToSource(current.markup)).replace(/\n\s*/g, " ")}</code>
            </div>
            <Tip label={fav ? "Remove from favourites" : "Add to favourites"}>
              <button type="button" className={`icon-btn icon-btn--sm symp__fav${fav ? " is-on" : ""}`} aria-pressed={fav} aria-label="Favourite" onMouseDown={(e) => e.preventDefault()} onClick={() => toggleFavourite(current.id)}><Star size={14} /></button>
            </Tip>
          </>
        ) : <span className="symp__hint">{builder ? "Pick a size, then insert." : "Hover a symbol to see its name."}</span>}
      </div>
      {!compact && (
        <div className="symp__keys" aria-hidden="true">
          <span><kbd className="kbd">↵</kbd> insert</span><span><kbd className="kbd">⇧↵</kbd> character</span><span><kbd className="kbd">{formatShortcut("Mod-Enter")}</kbd> keep open</span><span><kbd className="kbd">⌥←→</kbd> category</span>
        </div>
      )}
    </div>
  );
}

/** Rendered with the document's own engine where possible; the Unicode glyph meanwhile (and always for emoji). */
function Glyph({ item }: { item: PaletteItem }) {
  const src = item.kind === "emoji" ? null : item.kind === "template" ? (item.preview ?? templateToSource(item.math)) : item.math;
  const r = useMathPreview(src, { display: item.kind === "template", delay: 120, size: 16 });
  return (
    <div className="symp__glyph" aria-hidden="true">
      {r.state === "ok" ? <img src={r.url} alt="" style={{ width: r.width, height: r.height }} /> : <span className={item.kind === "emoji" ? "symp__glyph-emoji" : ""}>{item.glyph}</span>}
    </div>
  );
}

const DELIMS: { id: MatrixDelim; label: string }[] = [{ id: "(", label: "( )" }, { id: "[", label: "[ ]" }, { id: "{", label: "{ }" }, { id: "|", label: "| |" }, { id: "||", label: "‖ ‖" }, { id: "none", label: "none" }];

function MatrixBuilder({ onInsert }: { onInsert(t: string): void }) {
  const [size, setSize] = useState({ r: 2, c: 2 });
  const [hover, setHover] = useState<{ r: number; c: number } | null>(null);
  const [delim, setDelim] = useState<MatrixDelim>("(");
  const shown = hover ?? size;
  const tpl = buildMatrix(size.r, size.c, delim);
  const preview = useMathPreview(templateToSource(tpl), { delay: 150, size: 13 });
  return (
    <div className="symp__builder">
      <div className="symp__builder-row">
        <div className="symp__sizegrid" role="grid" aria-label="Matrix size" onMouseLeave={() => setHover(null)}>
          {Array.from({ length: 6 }, (_, r) => Array.from({ length: 6 }, (_, c) => (
            <button key={`${r}-${c}`} type="button" aria-label={`${r + 1} by ${c + 1}`} className={`symp__sizecell${r < shown.r && c < shown.c ? " is-on" : ""}`}
              onMouseEnter={() => setHover({ r: r + 1, c: c + 1 })} onClick={() => setSize({ r: r + 1, c: c + 1 })} />
          )))}
        </div>
        <div className="symp__builder-side">
          <span className="symp__size tnum">{shown.r} × {shown.c}</span>
          <div className="segmented symp__delims" role="group" aria-label="Brackets">
            {DELIMS.map((d) => <button key={d.id} type="button" aria-pressed={delim === d.id} onClick={() => setDelim(d.id)}>{d.label}</button>)}
          </div>
          <div className="symp__builder-preview">{preview.state === "ok" ? <img src={preview.url} alt="" style={{ width: preview.width, height: preview.height }} /> : <code>{templateToSource(tpl).replace(/\n\s*/g, " ")}</code>}</div>
          <button type="button" className="btn btn--primary btn--sm" onClick={() => onInsert(tpl)}>Insert {size.r}×{size.c} matrix</button>
        </div>
      </div>
    </div>
  );
}

function CasesBuilder({ onInsert }: { onInsert(t: string): void }) {
  const [rows, setRows] = useState(2);
  const [reverse, setReverse] = useState(false);
  const tpl = buildCases(rows, reverse);
  const preview = useMathPreview(`f(x) = ${templateToSource(tpl)}`, { delay: 150, size: 13 });
  return (
    <div className="symp__builder">
      <div className="symp__builder-row">
        <div className="symp__builder-side">
          <div className="symp__rows">
            <span className="field__label">Rows</span>
            <div className="segmented" role="group" aria-label="Rows">{[2, 3, 4, 5].map((n) => <button key={n} type="button" aria-pressed={rows === n} onClick={() => setRows(n)}>{n}</button>)}</div>
            <label className="td__check"><input type="checkbox" checked={reverse} onChange={(e) => setReverse(e.target.checked)} /> Brace on the right</label>
          </div>
          <div className="symp__builder-preview">{preview.state === "ok" ? <img src={preview.url} alt="" style={{ width: preview.width, height: preview.height }} /> : <code>{templateToSource(tpl).replace(/\n\s*/g, " ")}</code>}</div>
          <button type="button" className="btn btn--primary btn--sm" onClick={() => onInsert(tpl)}>Insert cases</button>
        </div>
      </div>
    </div>
  );
}
