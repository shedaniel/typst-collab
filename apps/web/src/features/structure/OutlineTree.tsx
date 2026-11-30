import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Braces, ChevronRight, FunctionSquare, IndentDecrease, IndentIncrease } from "lucide-react";
import { Tip } from "~/ui/Tooltip";
import { useCan } from "~/features/auth/access";
import { editorBridge } from "~/features/editor/bridge";
import { useWorkspace } from "~/features/workspace/store";
import { levelRangeAt, subtreeLast, type Heading } from "./sections";
import { moveHeading, moveHeadingBySibling, shiftSection, useStructure } from "./editorStructure";

const INDENT = 14;
const PAD = 6;

interface Row { i: number; h: Heading; depth: number; hasKids: boolean; open: boolean }

/** Stable-ish identity for collapse state: title + occurrence, survives edits elsewhere in the file. */
function keysOf(hs: Heading[]): string[] {
  const seen = new Map<string, number>();
  return hs.map((h) => { const k = `${h.level}|${h.title}`; const n = seen.get(k) ?? 0; seen.set(k, n + 1); return `${k}|${n}`; });
}

const collapsedByFile = new Map<string, Set<string>>();

interface Drop { before: number; level: number; y: number; valid: boolean }

export function OutlineTree({ filter }: { filter: string }) {
  const active = useWorkspace((s) => s.active);
  const goto = useWorkspace((s) => s.goto);
  const { path, headings, current, defs: allDefs } = useStructure();
  const [, bump] = useState(0);
  const [focusFrom, setFocusFrom] = useState<number | null>(null);
  const [drag, setDrag] = useState<{ src: number; startX: number } | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);
  const list = useRef<HTMLDivElement>(null);

  const live = !!active && path === active;
  const hs = live ? headings : [];
  const keys = useMemo(() => keysOf(hs), [hs]);
  const collapsed = (active && collapsedByFile.get(active)) || new Set<string>();
  const q = filter.trim().toLowerCase();
  const minLevel = Math.min(...hs.map((h) => h.level), 99);

  const rows: Row[] = useMemo(() => {
    const out: Row[] = [];
    if (q) {
      // matches plus their ancestors, everything expanded
      const keep = new Set<number>();
      hs.forEach((h, i) => {
        if (!h.title.toLowerCase().includes(q)) return;
        keep.add(i);
        let lvl = h.level;
        for (let j = i - 1; j >= 0; j--) if (hs[j]!.level < lvl) { keep.add(j); lvl = hs[j]!.level; }
      });
      hs.forEach((h, i) => { if (keep.has(i)) out.push({ i, h, depth: h.level - minLevel, hasKids: subtreeLast(hs, i) > i, open: true }); });
      return out;
    }
    for (let i = 0; i < hs.length; i++) {
      const h = hs[i]!;
      const last = subtreeLast(hs, i);
      const open = !collapsed.has(keys[i]!);
      out.push({ i, h, depth: Math.max(0, h.level - minLevel), hasKids: last > i, open });
      if (!open) i = last;
    }
    return out;
  }, [hs, keys, q, collapsed, minLevel]); // eslint-disable-line react-hooks/exhaustive-deps

  // the current section, or the closest visible ancestor when it is folded away
  const currentRow = useMemo(() => {
    let best = -1;
    for (const r of rows) if (r.i <= current && current <= subtreeLast(hs, r.i)) best = r.i;
    return best;
  }, [rows, current, hs]);

  useEffect(() => {
    if (currentRow < 0 || list.current?.contains(document.activeElement)) return;
    list.current?.querySelector<HTMLElement>(`[data-i="${currentRow}"]`)?.scrollIntoView({ block: "nearest" });
  }, [currentRow]);

  useLayoutEffect(() => {
    if (focusFrom == null) return;
    const i = hs.findIndex((h) => h.from === focusFrom);
    if (i < 0) return;
    list.current?.querySelector<HTMLElement>(`[data-i="${i}"]`)?.focus({ preventScroll: false });
    setFocusFrom(null);
  }, [hs, focusFrom]);

  const toggle = (i: number, open?: boolean) => {
    if (!active) return;
    const set = new Set(collapsedByFile.get(active) ?? []);
    const k = keys[i]!;
    const willOpen = open ?? set.has(k);
    if (willOpen) set.delete(k); else set.add(k);
    collapsedByFile.set(active, set);
    bump((n) => n + 1);
  };

  const view = () => (editorBridge.view && editorBridge.path === active ? editorBridge.view : null);
  const jump = (h: Heading) => active && goto({ path: active, line: h.line + 1, column: 1, endLine: h.line + 1, endColumn: h.lineEnd - h.from + 1 });
  const act = (fn: () => number | null) => { const from = fn(); if (from != null) setFocusFrom(from); };
  const move = (i: number, dir: -1 | 1) => { const v = view(); if (v) act(() => moveHeadingBySibling(v, i, dir)); };
  const shift = (i: number, d: -1 | 1) => { const v = view(); if (v) act(() => shiftSection(v, i, d)); };

  /* ---------------------------------------------------------------- drag and drop */

  const rowEls = () => [...(list.current?.querySelectorAll<HTMLElement>("[data-i]") ?? [])];

  const computeDrop = (e: React.DragEvent): Drop | null => {
    if (!drag || !list.current) return null;
    const els = rowEls();
    if (!els.length) return null;
    const box = list.current.getBoundingClientRect();
    let gap = els.length;
    for (let k = 0; k < els.length; k++) { const r = els[k]!.getBoundingClientRect(); if (e.clientY < r.top + r.height / 2) { gap = k; break; } }
    const before = gap < rows.length ? rows[gap]!.i : hs.length;
    const src = drag.src, last = subtreeLast(hs, src);
    const valid = !(before > src && before <= last);
    const { min, max } = levelRangeAt(hs, src, before);
    const wanted = hs[src]!.level + Math.round((e.clientX - drag.startX) / INDENT);
    const level = Math.max(min, Math.min(max, wanted));
    const edge = gap < els.length ? els[gap]!.getBoundingClientRect().top : els[els.length - 1]!.getBoundingClientRect().bottom;
    return { before, level, y: edge - box.top + list.current.scrollTop, valid };
  };

  const onDragOver = (e: React.DragEvent) => {
    if (!drag) return;
    e.preventDefault();
    const d = computeDrop(e);
    e.dataTransfer.dropEffect = d?.valid ? "move" : "none";
    setDrop((p) => (p && d && p.before === d.before && p.level === d.level && p.y === d.y && p.valid === d.valid ? p : d));
  };
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const d = computeDrop(e);
    const src = drag?.src;
    setDrag(null); setDrop(null);
    const v = view();
    if (!d || !d.valid || src == null || !v) return;
    act(() => moveHeading(v, src, d.before, d.level));
  };

  const can = useCan();
  const canEdit = can.canEdit && live && !!view();
  const dndOn = canEdit && !q;

  /* ---------------------------------------------------------------- keyboard */

  const onKeyDown = (e: React.KeyboardEvent, r: Row, k: number) => {
    const els = rowEls();
    const focus = (n: number) => { els[Math.max(0, Math.min(els.length - 1, n))]?.focus(); };
    if (e.altKey && e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) { e.preventDefault(); move(r.i, e.key === "ArrowUp" ? -1 : 1); return; }
    if (e.altKey && e.shiftKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) { e.preventDefault(); shift(r.i, e.key === "ArrowLeft" ? -1 : 1); return; }
    switch (e.key) {
      case "ArrowDown": e.preventDefault(); focus(k + 1); break;
      case "ArrowUp": e.preventDefault(); focus(k - 1); break;
      case "Home": e.preventDefault(); focus(0); break;
      case "End": e.preventDefault(); focus(els.length - 1); break;
      case "ArrowRight": e.preventDefault(); if (r.hasKids && !r.open) toggle(r.i, true); else if (r.hasKids) focus(k + 1); break;
      case "ArrowLeft": {
        e.preventDefault();
        if (r.hasKids && r.open && !q) { toggle(r.i, false); break; }
        for (let j = k - 1; j >= 0; j--) if (rows[j]!.h.level < r.h.level) { focus(j); break; }
        break;
      }
      case "Enter": case " ": e.preventDefault(); jump(r.h); break;
      default: break;
    }
  };

  const defs = live ? allDefs.filter((o) => !q || o.name.toLowerCase().includes(q)) : [];
  const [defsOpen, setDefsOpen] = useState(true);

  if (!active) return <p className="st-empty">Open a file to see its structure.</p>;
  if (!live) return <p className="st-empty">Reading the document…</p>;

  return (
    <div className="st-outline">
      {hs.length === 0 && <p className="st-empty">No headings yet. Start a line with <code>=</code> to add one.</p>}
      {hs.length > 0 && rows.length === 0 && <p className="st-empty">No heading matches “{filter}”.</p>}
      {rows.length > 0 && (
        <div
          ref={list} className={`st-tree${drag ? " is-dragging" : ""}`} role="tree" aria-label="Headings"
          onDragOver={onDragOver} onDrop={onDrop}
          onDragLeave={(e) => { if (!list.current?.contains(e.relatedTarget as Node)) setDrop(null); }}
        >
          {rows.map((r, k) => {
            const isCur = r.i === currentRow;
            return (
              <div
                key={r.i} data-i={r.i} role="treeitem" aria-level={r.depth + 1} aria-expanded={r.hasKids ? r.open : undefined} aria-current={isCur ? "location" : undefined}
                tabIndex={(currentRow >= 0 ? isCur : k === 0) ? 0 : -1}
                className={`st-row${isCur ? " is-current" : ""}${drag?.src === r.i ? " is-source" : ""}`}
                style={{ paddingLeft: PAD + r.depth * INDENT }}
                draggable={dndOn}
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData("text/x-typst-section", String(r.i));
                  setDrag({ src: r.i, startX: e.clientX });
                }}
                onDragEnd={() => { setDrag(null); setDrop(null); }}
                onClick={() => jump(r.h)}
                onKeyDown={(e) => onKeyDown(e, r, k)}
                title={dndOn ? "Drag to move this section; drag sideways to change its level" : undefined}
              >
                {r.hasKids ? (
                  <button type="button" className={`st-twisty${r.open ? " is-open" : ""}`} tabIndex={-1} aria-label={r.open ? "Collapse" : "Expand"} onClick={(e) => { e.stopPropagation(); toggle(r.i); }}>
                    <ChevronRight size={13} />
                  </button>
                ) : <span className="st-twisty st-twisty--leaf" aria-hidden="true" />}
                <span className="st-level" aria-hidden="true">H{r.h.level}</span>
                <span className="st-title">{r.h.title || <em>Untitled</em>}</span>
                <span className="st-line tnum">{r.h.line + 1}</span>
                {canEdit && (
                  <span className="st-actions" onClick={(e) => e.stopPropagation()}>
                    <Tip label="Move up" shortcut="Alt-Shift-ArrowUp"><button type="button" className="icon-btn icon-btn--sm" tabIndex={-1} aria-label="Move section up" onClick={() => move(r.i, -1)}><ArrowUp size={13} /></button></Tip>
                    <Tip label="Move down" shortcut="Alt-Shift-ArrowDown"><button type="button" className="icon-btn icon-btn--sm" tabIndex={-1} aria-label="Move section down" onClick={() => move(r.i, 1)}><ArrowDown size={13} /></button></Tip>
                    <Tip label="Promote (shallower)" shortcut="Alt-Shift-ArrowLeft"><button type="button" className="icon-btn icon-btn--sm" tabIndex={-1} aria-label="Promote section" disabled={r.h.level <= 1} onClick={() => shift(r.i, -1)}><IndentDecrease size={13} /></button></Tip>
                    <Tip label="Demote (deeper)" shortcut="Alt-Shift-ArrowRight"><button type="button" className="icon-btn icon-btn--sm" tabIndex={-1} aria-label="Demote section" onClick={() => shift(r.i, 1)}><IndentIncrease size={13} /></button></Tip>
                  </span>
                )}
              </div>
            );
          })}
          {drop && (
            <div className={`st-drop${drop.valid ? "" : " is-invalid"}`} style={{ top: drop.y, left: PAD + Math.max(0, drop.level - minLevel) * INDENT }} aria-hidden="true">
              <span className="st-drop__dot" /><span className="st-drop__lvl">{drop.valid ? `H${drop.level}` : "Inside itself"}</span>
            </div>
          )}
        </div>
      )}
      {defs.length > 0 && (
        <div className="st-defs">
          <button type="button" className="st-group" aria-expanded={defsOpen} onClick={() => setDefsOpen((o) => !o)}>
            <ChevronRight size={13} className={`st-group__chev${defsOpen ? " is-open" : ""}`} />Definitions<span className="st-count tnum">{defs.length}</span>
          </button>
          {defsOpen && defs.map((d, i) => (
            <button key={`${d.line}-${i}`} type="button" className="st-item st-item--mono" onClick={() => goto({ path: active, line: d.line, column: d.column })}>
              {d.kind === "function" ? <FunctionSquare size={13} className="st-ico st-ico--fn" /> : <Braces size={13} className="st-ico" />}
              <span className="st-title">{d.name}</span><span className="st-line tnum">{d.line}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
