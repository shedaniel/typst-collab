import type { Command, EditorView } from "@codemirror/view";
import { LSPPlugin } from "@codemirror/lsp-client";
import { getFiles } from "@typst-collab/shared";
import type * as Y from "yjs";
import { currentSession } from "~/features/collab/current";
import { bibIndexFor } from "~/features/bibliography/bibIndex";
import { useWorkspace } from "~/features/workspace/store";
import { toast } from "~/lib/toasts";
import { useLsp, type ReferenceHit } from "../lsp/store";
import { normalizeLocations } from "./lspLocations";
import { buildSymbols, definitionsOf, symbolInLine, usagesOf, type Loc, type ProjectSymbols, type Sym } from "./symbols";

/** Labels, citations and bibliography keys of the project, rebuilt lazily after any file changes. */
const cache = new WeakMap<Y.Doc, { dirty: boolean; value: ProjectSymbols | null }>();

function projectSymbols(): { sym: ProjectSymbols; text: (path: string) => string | undefined } | null {
  const s = currentSession.get();
  if (!s) return null;
  const files = getFiles(s.doc);
  let c = cache.get(s.doc);
  if (!c) { const entry = { dirty: true, value: null as ProjectSymbols | null }; files.observeDeep(() => { entry.dirty = true; }); cache.set(s.doc, entry); c = entry; }
  if (c.dirty || !c.value) {
    const typ = new Map<string, string>();
    files.forEach((yt, path) => { if (/\.typ$/i.test(path)) typ.set(path, yt.toString()); });
    const items = bibIndexFor(s.doc).get().items.map((i) => ({ key: i.key, path: i.path, line: i.line, format: i.format }));
    c.value = buildSymbols(typ, items);
    c.dirty = false;
  }
  return { sym: c.value, text: (p) => files.get(p)?.toString() };
}

/** The `@ref` / `<label>` at a document position. */
export function symbolAtPos(view: EditorView, pos: number): Sym | null {
  const line = view.state.doc.lineAt(pos);
  const s = symbolInLine(line.text, pos - line.from);
  return s ? { ...s, from: line.from + s.from, to: line.from + s.to } : null;
}

/** Can Cmd-click do something here? Refs always; a `<label>` only when it names a known label. */
export function isNavigable(sym: Sym): boolean {
  if (sym.kind === "ref") return true;
  const p = projectSymbols();
  return !!p && p.sym.labels.has(sym.name);
}

export interface Resolution { sym: Sym | null; targets: Loc[]; source: "lsp" | "index" | "none"; /** the caret is on the definition itself */ onDefinition: boolean }

async function lspTargets(view: EditorView, pos: number): Promise<Loc[]> {
  const p = LSPPlugin.get(view);
  if (!p || useLsp.getState().status !== "ready" || !p.client.serverCapabilities?.definitionProvider) return [];
  p.client.sync();
  try {
    const res = await Promise.race([
      p.client.request("textDocument/definition", { textDocument: { uri: p.uri }, position: p.toPosition(pos) }),
      new Promise<null>((r) => setTimeout(() => r(null), 3000)),
    ]);
    return normalizeLocations(res);
  } catch { return []; }
}

const here = (view: EditorView, l: Loc) => l.path === currentPath(view);
const currentPath = (view: EditorView) => useWorkspace.getState().active ?? "";
const covers = (l: Loc, line: number, col: number) => l.line === line && col >= l.column && col <= l.endColumn;

/**
 * One path for every definition request (F12, Cmd-click, peek, context menu): the language server first, then our own
 * index of labels and bibliography keys.
 */
export async function resolveDefinition(view: EditorView, pos = view.state.selection.main.head): Promise<Resolution> {
  const sym = symbolAtPos(view, pos);
  const line = view.state.doc.lineAt(pos);
  const col = pos - line.from + 1;
  let targets = await lspTargets(view, pos);
  let source: Resolution["source"] = targets.length ? "lsp" : "none";
  if (!targets.length && sym) {
    const p = projectSymbols();
    if (p) { targets = definitionsOf(sym.name, p.sym, p.text); if (targets.length) source = "index"; }
  }
  const onDefinition = !!sym && sym.kind === "label" && sym.definition && targets.some((t) => here(view, t) && covers(t, line.number, col));
  return { sym, targets, source, onDefinition };
}

export function openTarget(t: Loc) {
  useWorkspace.getState().goto({ path: t.path, line: t.line, column: t.column, endLine: t.endLine, endColumn: t.endColumn });
}

/** F12 / Cmd-click. On a label's own definition it lists the places that use it instead. */
export const goToDefinition: Command = (view) => {
  void goToDefinitionAt(view, view.state.selection.main.head);
  return true;
};

export async function goToDefinitionAt(view: EditorView, pos: number) {
  const r = await resolveDefinition(view, pos);
  if (r.onDefinition) { showReferences(view, pos); return; }
  const t = r.targets[0];
  if (!t) { toast.info(r.sym ? `No definition found for ${r.sym.kind === "ref" ? "@" : ""}${r.sym.name}` : "No definition found"); return; }
  openTarget(t);
}

/* ------------------------------------------------------------- references */

/** Usages found by our own index, as problem-panel rows. */
export function indexReferences(view: EditorView, pos: number): { query: string; hits: ReferenceHit[] } | null {
  const sym = symbolAtPos(view, pos);
  const p = projectSymbols();
  if (!sym || !p) return null;
  const hits = usagesOf(sym.name, p.sym, p.text).map((l): ReferenceHit => ({
    path: l.path, line: l.line, column: l.column,
    text: (l.path === currentPath(view) ? view.state.doc.line(Math.min(l.line, view.state.doc.lines)).text : p.text(l.path)?.split("\n")[l.line - 1] ?? "").trim(),
  }));
  return hits.length ? { query: `${sym.kind === "ref" ? "@" : "<"}${sym.name}${sym.kind === "ref" ? "" : ">"}`, hits } : null;
}

export function showReferences(view: EditorView, pos: number) {
  const r = indexReferences(view, pos);
  if (!r) { toast.info("No references found"); return; }
  if (r.hits.length <= 1) { toast.info("No other references", "Nothing else uses this label."); return; }
  useLsp.getState().set({ references: r });
}
