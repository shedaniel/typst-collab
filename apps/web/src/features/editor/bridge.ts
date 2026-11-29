import type { EditorView } from "@codemirror/view";

/** Lets non-React code (palette commands, LSP workspace, preview) reach the live editor. */
let view: EditorView | null = null;
let activePath: string | null = null;
const waiters = new Map<string, ((v: EditorView) => void)[]>();

export const editorBridge = {
  get view() { return view; },
  get path() { return activePath; },
  attach(v: EditorView | null, path: string | null) {
    view = v;
    activePath = path;
    if (v && path) {
      for (const w of waiters.get(path) ?? []) w(v);
      waiters.delete(path);
    }
  },
  /** Resolves with the editor view once `path` is the document shown in it. */
  whenActive(path: string, timeoutMs = 4000): Promise<EditorView | null> {
    if (view && activePath === path) return Promise.resolve(view);
    return new Promise((resolve) => {
      const list = waiters.get(path) ?? [];
      list.push(resolve);
      waiters.set(path, list);
      setTimeout(() => resolve(null), timeoutMs);
    });
  },
  focus() { view?.focus(); },
};
