import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LocateFixed } from "lucide-react";
import { basename } from "@typst-collab/shared";
import type { CollabSession } from "~/features/collab/session";
import { useProjectEntries, useYText } from "~/features/collab/hooks";
import { useWorkspace } from "~/features/workspace/store";
import { useEditorStatus } from "~/features/editor/status";
import { editorBridge } from "~/features/editor/bridge";
import { FileIcon } from "~/features/files/fileIcons";
import { useUi } from "~/lib/uiStore";
import { LruStore, sessionStorageOrNull } from "~/lib/lruStore";
import { Tip } from "~/ui/Tooltip";
import { BlockList, blockAtLine } from "./blockList";
import type { RenderContext } from "./render";
import "./notes.css";

/** Where a note's preview was scrolled to: the source line of the block at the top and how far into it, so it survives edits and tab switches. */
interface NotePos { line: number; dy: number }
export const notePositions = new LruStore<NotePos>({ max: 80, storage: sessionStorageOrNull(), storageKey: "typst-collab:notes-pos:v1" });

const topIn = (scroller: HTMLElement, el: HTMLElement) => el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * The rendered Markdown of the note being edited (replaces the Typst preview while a `.md` tab is active). It reads the note's
 * Y.Text, so it follows the local editor and every collaborator, and works when the editor is not on screen (phone Preview tab).
 */
export function NotesPreview({ session, projectId, path }: { session: CollabSession; projectId: string; path: string }) {
  const ytext = useYText(session, path);
  const entries = useProjectEntries(session);
  const follow = useUi((s) => s.followCursor);
  const setUi = useUi((s) => s.set);
  const scroller = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLElement>(null);
  const list = useRef<BlockList | null>(null);
  const [empty, setEmpty] = useState(false);
  const userScrolledAt = useRef(0);

  // everything besides the text that the rendering depends on: which files exist (links, images) and when assets changed
  const index = useMemo(() => {
    const m = new Map<string, { type: "file" | "asset"; updatedAt?: number }>();
    for (const e of entries) if (e.type !== "dir") m.set(e.path, { type: e.type, updatedAt: e.updatedAt });
    return m;
  }, [entries]);
  const contextKey = useMemo(() => `${projectId}\0${path}\0${[...index].map(([p, v]) => `${v.type[0]}${p}\0${v.updatedAt ?? ""}`).join("\n")}`, [index, projectId, path]);
  const ctx = useRef<{ ctx: RenderContext; key: string }>({ ctx: { projectId, path, lookup: () => undefined }, key: "" });
  ctx.current = { ctx: { projectId, path, lookup: (p) => index.get(p) }, key: contextKey };

  const render = useRef<() => void>(() => undefined);
  const firstPaint = useRef(true);

  // (re)render on every change of the note, local or remote, debounced; and at once when the files it may refer to change
  useEffect(() => {
    const host = body.current;
    const sc = scroller.current;
    if (!ytext || !host || !sc) return;
    const bl = new BlockList(host);
    list.current = bl;
    firstPaint.current = true;
    let timer = 0;
    const run = () => {
      const text = ytext.toString();
      setEmpty(text.trim() === "");
      bl.update(text, ctx.current.ctx, ctx.current.key);
      if (firstPaint.current) { firstPaint.current = false; restore(sc, host, projectId, path); }
    };
    render.current = run;
    run();
    const onChange = () => { window.clearTimeout(timer); timer = window.setTimeout(run, 150); };
    ytext.observe(onChange);
    return () => { ytext.unobserve(onChange); window.clearTimeout(timer); bl.clear(); list.current = null; render.current = () => undefined; };
  }, [ytext, projectId, path]);
  useEffect(() => { render.current(); }, [contextKey]);

  // remember the scroll position (one capture per frame) for the next time this note's preview is shown
  useEffect(() => {
    const sc = scroller.current, host = body.current;
    if (!sc || !host) return;
    let raf = 0;
    const save = () => {
      raf = 0;
      if (!sc.isConnected || firstPaint.current) return;
      let hit: HTMLElement | null = null;
      for (const el of host.children) { if (topIn(sc, el as HTMLElement) + (el as HTMLElement).offsetHeight > sc.scrollTop + 1) { hit = el as HTMLElement; break; } }
      const line = hit ? Number(hit.dataset.line) : NaN;
      if (hit && Number.isFinite(line)) notePositions.set(projectId, path, { line, dy: sc.scrollTop - topIn(sc, hit) });
      else notePositions.set(projectId, path, { line: 1, dy: sc.scrollTop });
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(save); };
    const onUser = () => { userScrolledAt.current = performance.now(); };
    sc.addEventListener("scroll", onScroll, { passive: true });
    for (const ev of ["wheel", "touchstart", "pointerdown", "keydown"]) sc.addEventListener(ev, onUser, { passive: true });
    return () => { sc.removeEventListener("scroll", onScroll); for (const ev of ["wheel", "touchstart", "pointerdown", "keydown"]) sc.removeEventListener(ev, onUser); cancelAnimationFrame(raf); };
  }, [projectId, path]);

  // follow the caret: keep the block being edited in view (and marked), unless the reader is scrolling the preview themselves
  useEffect(() => {
    const host = body.current, sc = scroller.current;
    if (!follow || !host || !sc) return;
    let marked: HTMLElement | null = null;
    const apply = (line: number, scroll: boolean) => {
      const el = blockAtLine(host, line);
      if (marked && marked !== el) marked.classList.remove("is-current");
      marked = el;
      if (!el) return;
      el.classList.add("is-current");
      if (!scroll) return;
      const top = topIn(sc, el), bottom = top + el.offsetHeight;
      const margin = 48;
      if (top < sc.scrollTop + margin || bottom > sc.scrollTop + sc.clientHeight - margin) {
        sc.scrollTo({ top: Math.max(0, top - sc.clientHeight * 0.3), behavior: reduced() ? "auto" : "smooth" });
      }
    };
    let last = -1;
    const sync = (line: number) => {
      if (line === last || editorBridge.path !== path) return;
      last = line;
      apply(line, performance.now() - userScrolledAt.current > 1500);
    };
    sync(useEditorStatus.getState().line);
    const un = useEditorStatus.subscribe((s) => sync(s.line));
    return () => { un(); marked?.classList.remove("is-current"); };
  }, [follow, path, ytext]);

  const onClick = useCallback((e: React.MouseEvent<HTMLElement>) => {
    const target = e.target as HTMLElement;
    const a = target.closest("a");
    if (a && e.currentTarget.contains(a)) {
      if (a.dataset.mdFile) {
        if (e.metaKey || e.ctrlKey || e.shiftKey) { /* the browser opens ?file= in a new tab */ return; }
        e.preventDefault();
        useWorkspace.getState().open(a.dataset.mdFile, { pin: true });
        return;
      }
      if (a.dataset.mdAnchor !== undefined) {
        e.preventDefault();
        const id = a.dataset.mdAnchor;
        const host = body.current, sc = scroller.current;
        const t = host && ([...host.querySelectorAll<HTMLElement>("[data-slug]")].find((h) => h.dataset.slug === id) ?? [...host.querySelectorAll<HTMLElement>("[data-slug]")].find((h) => h.dataset.slug === id.toLowerCase()));
        if (t && sc) sc.scrollTo({ top: topIn(sc, t) - 12, behavior: reduced() ? "auto" : "smooth" });
        return;
      }
      return; // external links open in a new tab through their own target
    }
    // Cmd/Ctrl-click anywhere in a block: show its source line in the editor
    if (e.metaKey || e.ctrlKey) {
      const block = target.closest<HTMLElement>("[data-line]");
      if (block) { e.preventDefault(); useWorkspace.getState().goto({ path, line: Number(block.dataset.line) || 1, column: 1 }); }
    }
  }, [path]);

  return (
    <section className="np" aria-label="Markdown preview">
      <div className="np__bar">
        <span className="np__file"><FileIcon path={path} /><span className="np__name" title={path}>{basename(path)}</span></span>
        <span className="chip chip--ok np__chip">Preview</span>
        <span className="np__spacer" />
        <Tip label={follow ? "Follow cursor: on" : "Follow cursor: off"} desc="Scrolls to the block you are editing. Cmd/Ctrl-click a block to open its source."><button type="button" className={`icon-btn icon-btn--sm${follow ? " is-on" : ""}`} aria-label="Follow cursor" aria-pressed={follow} onClick={() => setUi("followCursor", !follow)}><LocateFixed size={14} /></button></Tip>
      </div>
      <div className="np__scroll" ref={scroller} tabIndex={0} role="region" aria-label={`Rendered ${basename(path)}`}>
        {empty && (
          <div className="np__empty">
            <p className="np__empty-title">Nothing to preview yet</p>
            <p>Write some Markdown in <b>{basename(path)}</b> and it appears here as you type.</p>
          </div>
        )}
        <article className="md-body" ref={body} onClick={onClick} hidden={empty} />
      </div>
    </section>
  );
}

function restore(sc: HTMLElement, host: HTMLElement, projectId: string, path: string) {
  const pos = notePositions.peek(projectId, path);
  if (!pos) { sc.scrollTop = 0; return; }
  const apply = () => {
    const el = blockAtLine(host, pos.line);
    sc.scrollTop = Math.max(0, el ? topIn(sc, el) + pos.dy : pos.dy);
  };
  apply();
  requestAnimationFrame(apply);
  window.setTimeout(apply, 250);
}
