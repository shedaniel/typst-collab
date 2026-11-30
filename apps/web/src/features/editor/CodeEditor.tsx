import { isTouchDevice } from "~/lib/viewport";
import { useEffect, useLayoutEffect, useRef } from "react";
import { EditorState, EditorSelection, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import * as Y from "yjs";
import { useUi } from "~/lib/uiStore";
import type { CollabSession } from "~/features/collab/session";
import { useWorkspace } from "~/features/workspace/store";
import { buildExtensions, readOnlyCompartment, readOnlyExtension, completionCompartment, completionExtension, lspUiCompartment, lspUiExtension, vimCompartment, wrapCompartment } from "./extensions";
import { flashRange } from "./extensions/flash";
import { guidesCompartment, guidesExtension, rainbowCompartment, rainbowExtension, whitespaceCompartment, whitespaceExtension } from "./extensions/decorations";
import { editorBridge } from "./bridge";
import { useLsp } from "./lsp/store";
import { refreshOutlineFor } from "~/features/notes/outline";
import { fileKind } from "~/features/notes/kind";
import { loadFileLanguage } from "~/features/notes/language";
import { useEditorStatus } from "./status";
import { useKeymap } from "~/lib/keymap";
import { ySyncAnnotation } from "y-codemirror.next";
import { emitSourceCursor } from "~/features/preview/sourceCursor";
import { useAccess } from "~/features/auth/access";
import { editorPositions, makeEditorPos, resolveEditorPos } from "./viewPositions";

const undoManagers = new WeakMap<Y.Text, Y.UndoManager>();
/** The editor's undo manager for a file (lets features group an edit into exactly one undo step). */
export const undoManagerOf = (ytext: Y.Text) => undoManagers.get(ytext) ?? null;
let vimModule: Promise<Extension> | null = null;
let consumedJump = 0;

/** Where the viewport and the selection are right now, in a form that survives edits (see viewPositions.ts). */
function captureView(view: EditorView, ytext: Y.Text) {
  const st = view.scrollDOM.scrollTop, pad = view.documentPadding.top;
  const h = st - pad;
  const block = h <= 0 ? null : view.lineBlockAtHeight(h);
  const sel = view.state.selection.main;
  return makeEditorPos(ytext, { topIndex: block ? Math.min(block.from, ytext.length) : 0, dy: block ? h - block.top : h, anchor: Math.min(sel.anchor, ytext.length), head: Math.min(sel.head, ytext.length) });
}

/**
 * Put the saved top line back, before the first paint and again as line heights settle (fonts, wrapping, measured heights).
 * Anchored to a document position, not raw pixels. Any manual scroll or key press by the user ends it.
 */
function restoreScroll(view: EditorView, topIndex: number, dy: number): { cancel(): void; pending(): boolean } {
  let live = true;
  const apply = () => {
    if (!live) return;
    view.requestMeasure({
      key: "restore-scroll",
      read: (v) => v.lineBlockAt(Math.min(topIndex, v.state.doc.length)).top + v.documentPadding.top + dy,
      write: (y, v) => { if (live) v.scrollDOM.scrollTop = Math.max(0, y); },
    });
  };
  const stop = () => { live = false; };
  for (const ev of ["wheel", "touchstart", "mousedown", "keydown"]) view.scrollDOM.addEventListener(ev, stop, { once: true, passive: true });
  apply();
  requestAnimationFrame(apply);
  void document.fonts?.ready.then(apply);
  const timers = [setTimeout(apply, 120), setTimeout(apply, 400), setTimeout(stop, 900)];
  // while it is pending the view is not where the user left it yet: do not save over the position being restored
  return { cancel: () => { live = false; timers.forEach(clearTimeout); }, pending: () => live };
}

const loadVim = () => (vimModule ??= import("@replit/codemirror-vim").then((m) => m.vim({ status: false })));

function undoManagerFor(ytext: Y.Text) {
  let um = undoManagers.get(ytext);
  if (!um) { um = new Y.UndoManager(ytext, { captureTimeout: 500 }); undoManagers.set(ytext, um); }
  return um;
}

interface Props { session: CollabSession; path: string; ytext: Y.Text; projectId: string }

/** One CodeMirror view bound to one Y.Text. Remounted (by key) when the file changes. */
export function CodeEditor({ session, path, ytext, projectId }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const wrap = useUi((s) => s.wrap);
  const vimOn = useUi((s) => s.vim) && !isTouchDevice(); // Vim keys make no sense on a touch screen
  const fontSize = useUi((s) => s.fontSize);
  const rainbow = useUi((s) => s.rainbow);
  const guides = useUi((s) => s.guides);
  const whitespace = useUi((s) => s.whitespace);
  const typst = fileKind(path) === "typst";
  const lspStatus = useLsp((s) => s.status);
  const lspClient = useLsp((s) => s.client);
  const jump = useWorkspace((s) => s.jump);
  const keymapVersion = useKeymap((s) => s.version);

  // a layout effect: the saved position is applied before the first paint, so there is no flash of the top of the file
  useLayoutEffect(() => {
    const prefs = useUi.getState();
    const lsp = useLsp.getState();
    const kind = fileKind(path);
    const typst = kind === "typst";
    const outlineTimer = { id: 0 };
    const onDoc = EditorView.updateListener.of((u) => {
      if (u.selectionSet) remember();
      if (typst && (u.selectionSet || u.docChanged) && u.transactions.some((tr) => !tr.annotation(ySyncAnnotation))) emitSourceCursor(u.view); // only Typst has a rendered counterpart to follow
      if (!u.docChanged) return;
      if (u.transactions.some((t) => t.isUserEvent("input") || t.isUserEvent("delete"))) { useWorkspace.getState().pin(path); if (useWorkspace.getState().following != null) useWorkspace.getState().follow(null); }
      window.clearTimeout(outlineTimer.id);
      outlineTimer.id = window.setTimeout(() => void refreshOutlineFor(u.view, path), kind === "typst" ? 700 : 250);
    });
    const saved = editorPositions.get(projectId, path);
    const where = saved ? resolveEditorPos(saved, ytext) : null;
    const view = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: ytext.toString(),
        selection: where ? EditorSelection.single(where.anchor, where.head) : undefined,
        extensions: [
          buildExtensions({
            path, ytext, awareness: session.awareness, undoManager: undoManagerFor(ytext),
            lsp: lsp.client, lspReady: lsp.status === "ready", wrap: prefs.wrap, vim: null, tabSize: 2,
            rainbow: prefs.rainbow, guides: prefs.guides, whitespace: prefs.whitespace,
          }),
          onDoc,
        ],
      }),
    });
    viewRef.current = view;
    const restoring = where && !jumpPending(path) ? restoreScroll(view, where.topIndex, where.dy) : null;
    const onScroll = () => {
      const st = view.scrollDOM.scrollTop;
      useEditorStatus.getState().set({ scrolled: st > 2, topLine: st <= 2 ? 1 : view.state.doc.lineAt(view.lineBlockAtHeight(Math.max(0, st - view.documentPadding.top)).from).number });
    };
    // Keep the latest position as it changes (one capture per frame): by the time an unmounting view's cleanup runs, React may
    // already have detached it, and a detached scroller reads scrollTop 0.
    let saveRaf = 0;
    const remember = () => { if (saveRaf) return; saveRaf = requestAnimationFrame(() => { saveRaf = 0; if (view.dom.isConnected && !restoring?.pending()) editorPositions.set(projectId, path, captureView(view, ytext)); }); };
    const onScrollSave = () => { onScroll(); remember(); };
    view.scrollDOM.addEventListener("scroll", onScrollSave, { passive: true });
    onScroll(); // a new file starts unscrolled: clear whatever the previous one left behind
    // The pinned-heading bar can grow right after a keyboard move scrolled the caret up: nudge the caret out from under
    // it. Only after typing/navigation keys, never after a wheel or drag scroll (that would drag the user back).
    let lastKey = 0;
    const onKey = () => { lastKey = performance.now(); };
    view.contentDOM.addEventListener("keydown", onKey);
    const unsubSticky = useEditorStatus.subscribe((s, prev) => {
      if (s.stickyHeight <= prev.stickyHeight || performance.now() - lastKey > 400) return;
      requestAnimationFrame(() => {
        const head = view.state.selection.main.head;
        const c = view.coordsAtPos(head);
        if (c && c.top < view.scrollDOM.getBoundingClientRect().top + s.stickyHeight - 1) view.dispatch({ effects: EditorView.scrollIntoView(head, { y: "nearest" }) });
      });
    });
    editorBridge.attach(view, path);
    session.setFile(path);
    void refreshOutlineFor(view, path);
    let alive = true;
    if (kind === "code") void loadFileLanguage(view, path, () => alive); // the grammar arrives in the background
    if (!jumpPending(path) && useWorkspace.getState().following == null) view.focus();

    return () => {
      alive = false;
      window.clearTimeout(outlineTimer.id);
      const wasRestoring = !!restoring?.pending();
      restoring?.cancel();
      cancelAnimationFrame(saveRaf);
      view.scrollDOM.removeEventListener("scroll", onScrollSave);
      unsubSticky();
      view.contentDOM.removeEventListener("keydown", onKey);
      if (view.dom.isConnected && !wasRestoring) editorPositions.set(projectId, path, captureView(view, ytext)); // else the last capture stands
      if (editorBridge.view === view) editorBridge.attach(null, null);
      view.destroy();
      viewRef.current = null;
    };
  }, [path, ytext, session, keymapVersion, projectId]);

  const editable = useAccess((s) => s.canEdit && s.denied === null);
  useEffect(() => { viewRef.current?.dispatch({ effects: readOnlyCompartment.reconfigure(readOnlyExtension(!editable)) }); }, [editable, path, ytext]);

  useEffect(() => { // preferences
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: wrapCompartment.reconfigure(wrap ? EditorView.lineWrapping : []) });
  }, [wrap, path, ytext]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: [rainbowCompartment.reconfigure(rainbowExtension(rainbow && typst)), guidesCompartment.reconfigure(guidesExtension(guides)), whitespaceCompartment.reconfigure(whitespaceExtension(whitespace))] });
  }, [rainbow, guides, whitespace, path, ytext, typst]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !typst) return; // the language server only knows Typst: notes and data files keep their own completion
    view.dispatch({ effects: [completionCompartment.reconfigure(completionExtension(lspStatus === "ready")), lspUiCompartment.reconfigure(lspUiExtension(lspStatus === "ready"))] });
    if (lspStatus === "ready") void refreshOutlineFor(view, path);
  }, [lspStatus, path, ytext, lspClient, typst]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    let live = true;
    if (!vimOn) {
      view.dispatch({ effects: vimCompartment.reconfigure([]) });
      useEditorStatus.getState().set({ vimMode: null });
      return;
    }
    void loadVim().then(async (ext) => {
      if (!live) return;
      view.dispatch({ effects: vimCompartment.reconfigure(ext) });
      const { getCM } = await import("@replit/codemirror-vim");
      const cm = getCM(view);
      useEditorStatus.getState().set({ vimMode: "normal" });
      cm?.on("vim-mode-change", (e: { mode: string; subMode?: string }) => useEditorStatus.getState().set({ vimMode: e.subMode ? `${e.mode} ${e.subMode}` : e.mode }));
    });
    return () => { live = false; };
  }, [vimOn, path, ytext]);

  useEffect(() => { // jump requests (problems, outline, search, preview)
    const view = viewRef.current;
    if (!view || !jump || jump.path !== path || jump.seq <= consumedJump) return;
    consumedJump = jump.seq;
    const doc = view.state.doc;
    const line = doc.line(Math.max(1, Math.min(doc.lines, jump.line)));
    const from = Math.min(line.to, line.from + Math.max(0, jump.column - 1));
    let to = from;
    if (jump.endLine) to = Math.min(doc.length, doc.line(Math.max(1, Math.min(doc.lines, jump.endLine))).from + Math.max(0, (jump.endColumn ?? 1) - 1));
    view.dispatch({ selection: { anchor: from }, effects: EditorView.scrollIntoView(from, { y: "center" }) });
    if (jump.silent && fileKind(path) === "typst") emitSourceCursor(view);
    if (!jump.silent) { view.focus(); flashRange(view, from, to > from ? to : line.to); }
  }, [jump, path, ytext]);

  return <div ref={host} className="cm-host" style={{ ["--editor-size" as string]: `${isTouchDevice() ? Math.max(16, fontSize) : fontSize}px` }} />;
}

const jumpPending = (path: string) => { const j = useWorkspace.getState().jump; return !!j && j.path === path && j.seq > consumedJump; };
