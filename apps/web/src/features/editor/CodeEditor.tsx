import { useEffect, useRef } from "react";
import { EditorState, EditorSelection, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import * as Y from "yjs";
import { useUi } from "~/lib/uiStore";
import type { CollabSession } from "~/features/collab/session";
import { useWorkspace } from "~/features/workspace/store";
import { buildExtensions, completionCompartment, completionExtension, lspUiCompartment, lspUiExtension, vimCompartment, wrapCompartment } from "./extensions";
import { flashRange } from "./extensions/flash";
import { guidesCompartment, guidesExtension, rainbowCompartment, rainbowExtension, whitespaceCompartment, whitespaceExtension } from "./extensions/decorations";
import { editorBridge } from "./bridge";
import { useLsp } from "./lsp/store";
import { refreshOutline } from "./lsp/features";
import { useEditorStatus } from "./status";
import { useKeymap } from "~/lib/keymap";
import { ySyncAnnotation } from "y-codemirror.next";
import { emitSourceCursor } from "~/features/preview/sourceCursor";

const undoManagers = new WeakMap<Y.Text, Y.UndoManager>();
/** The editor's undo manager for a file (lets features group an edit into exactly one undo step). */
export const undoManagerOf = (ytext: Y.Text) => undoManagers.get(ytext) ?? null;
const viewStates = new Map<string, { anchor: number; head: number; scrollTop: number }>();
let vimModule: Promise<Extension> | null = null;
let consumedJump = 0;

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
  const vimOn = useUi((s) => s.vim);
  const fontSize = useUi((s) => s.fontSize);
  const rainbow = useUi((s) => s.rainbow);
  const guides = useUi((s) => s.guides);
  const whitespace = useUi((s) => s.whitespace);
  const lspStatus = useLsp((s) => s.status);
  const lspClient = useLsp((s) => s.client);
  const jump = useWorkspace((s) => s.jump);
  const keymapVersion = useKeymap((s) => s.version);
  void projectId;

  useEffect(() => {
    const prefs = useUi.getState();
    const lsp = useLsp.getState();
    const outlineTimer = { id: 0 };
    const onDoc = EditorView.updateListener.of((u) => {
      if ((u.selectionSet || u.docChanged) && u.transactions.some((tr) => !tr.annotation(ySyncAnnotation))) emitSourceCursor(u.view);
      if (!u.docChanged) return;
      if (u.transactions.some((t) => t.isUserEvent("input") || t.isUserEvent("delete"))) { useWorkspace.getState().pin(path); if (useWorkspace.getState().following != null) useWorkspace.getState().follow(null); }
      window.clearTimeout(outlineTimer.id);
      outlineTimer.id = window.setTimeout(() => void refreshOutline(u.view), 700);
    });
    const view = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: ytext.toString(),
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
    const saved = viewStates.get(path);
    if (saved) {
      const len = view.state.doc.length;
      view.dispatch({ selection: EditorSelection.single(Math.min(saved.anchor, len), Math.min(saved.head, len)) });
      requestAnimationFrame(() => { view.scrollDOM.scrollTop = saved.scrollTop; onScroll(); });
    }
    const onScroll = () => {
      const st = view.scrollDOM.scrollTop;
      useEditorStatus.getState().set({ scrolled: st > 2, topLine: st <= 2 ? 1 : view.state.doc.lineAt(view.lineBlockAtHeight(Math.max(0, st - view.documentPadding.top)).from).number });
    };
    view.scrollDOM.addEventListener("scroll", onScroll, { passive: true });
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
    void refreshOutline(view);
    if (!jumpPending(path) && useWorkspace.getState().following == null) view.focus();

    return () => {
      window.clearTimeout(outlineTimer.id);
      view.scrollDOM.removeEventListener("scroll", onScroll);
      unsubSticky();
      view.contentDOM.removeEventListener("keydown", onKey);
      viewStates.set(path, { anchor: view.state.selection.main.anchor, head: view.state.selection.main.head, scrollTop: view.scrollDOM.scrollTop });
      if (editorBridge.view === view) editorBridge.attach(null, null);
      view.destroy();
      viewRef.current = null;
    };
  }, [path, ytext, session, keymapVersion]);

  useEffect(() => { // preferences
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: wrapCompartment.reconfigure(wrap ? EditorView.lineWrapping : []) });
  }, [wrap, path, ytext]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: [rainbowCompartment.reconfigure(rainbowExtension(rainbow)), guidesCompartment.reconfigure(guidesExtension(guides)), whitespaceCompartment.reconfigure(whitespaceExtension(whitespace))] });
  }, [rainbow, guides, whitespace, path, ytext]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: [completionCompartment.reconfigure(completionExtension(lspStatus === "ready")), lspUiCompartment.reconfigure(lspUiExtension(lspStatus === "ready"))] });
    if (lspStatus === "ready") void refreshOutline(view);
  }, [lspStatus, path, ytext, lspClient]);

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
    if (jump.silent) emitSourceCursor(view);
    if (!jump.silent) { view.focus(); flashRange(view, from, to > from ? to : line.to); }
  }, [jump, path, ytext]);

  return <div ref={host} className="cm-host" style={{ ["--editor-size" as string]: `${fontSize}px` }} />;
}

const jumpPending = (path: string) => { const j = useWorkspace.getState().jump; return !!j && j.path === path && j.seq > consumedJump; };
