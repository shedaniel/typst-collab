import { Decoration, EditorView, ViewPlugin, type DecorationSet } from "@codemirror/view";
import { StateEffect, StateField, type Extension } from "@codemirror/state";
import { syntaxTree } from "@codemirror/language";
import { LSPPlugin, jumpToDefinition } from "@codemirror/lsp-client";
import { dirname, getAssets, getFiles, normalizePath } from "@typst-collab/shared";
import { currentSession } from "~/features/collab/current";
import { useWorkspace } from "~/features/workspace/store";
import { toast } from "~/lib/toasts";

interface Target { from: number; to: number; run(): void }

const PATH_FUNCS = new Set(["image", "read", "csv", "json", "yaml", "toml", "xml", "cbor", "bibliography", "include", "import", "pdf", "cite"]);

const exists = (path: string) => {
  const s = currentSession.get();
  return !!s && (getFiles(s.doc).has(path) || getAssets(s.doc).has(path));
};

function resolveProjectPath(from: string, ref: string): string | null {
  try {
    const joined = ref.startsWith("/") ? ref.slice(1) : dirname(from) ? `${dirname(from)}/${ref}` : ref;
    const parts: string[] = [];
    for (const seg of joined.split("/")) { if (seg === "..") parts.pop(); else if (seg && seg !== ".") parts.push(seg); }
    return normalizePath(parts.join("/"));
  } catch { return null; }
}

function findLabel(name: string): { path: string; line: number; column: number } | null {
  const s = currentSession.get();
  if (!s) return null;
  const needle = `<${name}>`;
  for (const [path, yt] of getFiles(s.doc)) {
    const text = yt.toString();
    const i = text.indexOf(needle);
    if (i >= 0) { const before = text.slice(0, i).split("\n"); return { path, line: before.length, column: before[before.length - 1]!.length + 1 }; }
  }
  return null;
}

/** What is under the pointer that can be followed: import/include/image paths, @preview packages, links, @refs. */
export function targetAt(view: EditorView, pos: number, filePath: string): Target | null {
  const tree = syntaxTree(view.state);
  const node = tree.resolveInner(pos, 1);
  const text = (n: { from: number; to: number }) => view.state.sliceDoc(n.from, n.to);

  if (node.name === "Link") {
    const url = text(node);
    return { from: node.from, to: node.to, run: () => window.open(url, "_blank", "noopener") };
  }
  if (node.name === "Ref") {
    const label = text(node).replace(/^@/, "");
    return { from: node.from, to: node.to, run: () => {
      const hit = findLabel(label);
      if (hit) useWorkspace.getState().goto(hit); else toast.info(`No label <${label}> found`);
    } };
  }
  if (node.name === "Str") {
    const ref = text(node).slice(1, -1);
    // within a call to image(), include, import, read(), …
    let p = node.parent;
    let callee = "";
    for (let i = 0; p && i < 6; i++, p = p.parent) {
      if (p.name === "FuncCall") { callee = text(p.firstChild ?? p).replace(/\(.*/s, "").split(".").pop() ?? ""; break; }
      if (p.name === "ModuleImport" || p.name === "ModuleInclude") { callee = "import"; break; }
    }
    if (callee === "link") return { from: node.from, to: node.to, run: () => window.open(ref, "_blank", "noopener") };
    if (PATH_FUNCS.has(callee)) {
      const pkg = /^@preview\/([^:]+):(.+)$/.exec(ref);
      if (pkg) return { from: node.from, to: node.to, run: () => window.open(`https://typst.app/universe/package/${pkg[1]}`, "_blank", "noopener") };
      const path = resolveProjectPath(filePath, ref);
      if (path && exists(path)) return { from: node.from, to: node.to, run: () => useWorkspace.getState().open(path, { pin: true }) };
    }
  }
  return null;
}

const setHover = StateEffect.define<{ from: number; to: number } | null>();
const mark = Decoration.mark({ class: "cm-modlink" });
const hoverField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(d, tr) {
    d = d.map(tr.changes);
    for (const e of tr.effects) if (e.is(setHover)) d = e.value ? Decoration.set([mark.range(e.value.from, e.value.to)]) : Decoration.none;
    return d;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/**
 * Cmd/Ctrl-click follows what is under the pointer. While the modifier is held, followable things are underlined
 * with a pointer cursor. Anything else falls through to the language server's go-to-definition.
 */
export function modLinks(filePath: string): Extension {
  const clear = (view: EditorView) => { view.dom.classList.remove("cm-mod-held"); if (view.state.field(hoverField).size) view.dispatch({ effects: setHover.of(null) }); };
  return [
    hoverField,
    ViewPlugin.fromClass(class {
      lastPos = -1;
      constructor(readonly view: EditorView) {
        this.onKey = this.onKey.bind(this);
        window.addEventListener("keydown", this.onKey);
        window.addEventListener("keyup", this.onKey);
        window.addEventListener("blur", this.onBlur);
      }
      onBlur = () => clear(this.view);
      onKey(e: KeyboardEvent) {
        const held = e.metaKey || e.ctrlKey;
        this.view.dom.classList.toggle("cm-mod-held", held);
        if (!held) clear(this.view); else if (this.lastPos >= 0) this.mark(this.lastPos);
      }
      mark(pos: number) {
        const t = targetAt(this.view, pos, filePath);
        this.view.dispatch({ effects: setHover.of(t ? { from: t.from, to: t.to } : null) });
      }
      destroy() { window.removeEventListener("keydown", this.onKey); window.removeEventListener("keyup", this.onKey); window.removeEventListener("blur", this.onBlur); }
    }),
    EditorView.domEventHandlers({
      mousemove(e, view) {
        const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
        if (!(e.metaKey || e.ctrlKey)) return false;
        if (pos == null) { clear(view); return false; }
        const t = targetAt(view, pos, filePath);
        view.dispatch({ effects: setHover.of(t ? { from: t.from, to: t.to } : null) });
        view.dom.classList.toggle("cm-mod-held", true);
        return false;
      },
      mouseleave(_e, view) { clear(view); return false; },
      mousedown(e, view) {
        if (e.button !== 0 || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return false;
        const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
        if (pos == null) return false;
        const t = targetAt(view, pos, filePath);
        if (t) { e.preventDefault(); t.run(); return true; }
        if (!LSPPlugin.get(view)) return false;
        view.dispatch({ selection: { anchor: pos } });
        jumpToDefinition(view);
        return true;
      },
    }),
    EditorView.baseTheme({
      ".cm-modlink": { textDecoration: "underline", textUnderlineOffset: "3px", color: "var(--accent) !important", cursor: "pointer" },
      "&.cm-mod-held .cm-content": { cursor: "default" },
    }),
  ];
}
