import type * as lsp from "vscode-languageserver-protocol";
import { Text } from "@codemirror/state";
import type { Command, EditorView } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";
import { LSPPlugin } from "@codemirror/lsp-client";
import { getFiles } from "@typst-collab/shared";
import { toast } from "~/lib/toasts";
import { currentSession } from "~/features/collab/current";
import { useWorkspace } from "~/features/workspace/store";
import { editorBridge } from "../bridge";
import { useLsp, type OutlineItem, type ReferenceHit } from "./store";
import { uriToPath } from "./uri";
import { indexReferences } from "../navigation";

const plugin = (view: EditorView) => LSPPlugin.get(view);
const hasCap = (p: LSPPlugin, cap: keyof lsp.ServerCapabilities) => !!p.client.serverCapabilities?.[cap];

/* ---------------------------------------------------------------- outline */

function kindOf(k: number, name: string): OutlineItem["kind"] {
  if (name.startsWith("<")) return "label";
  if (k === 12 || k === 6 || k === 9) return "function";
  if (k === 13 || k === 14 || k === 7 || k === 8) return "variable";
  if (k === 15 || k === 2 || k === 3 || k === 5) return "heading";
  return "other";
}

function flattenSymbols(syms: (lsp.DocumentSymbol | lsp.SymbolInformation)[]): OutlineItem[] {
  const out: OutlineItem[] = [];
  const walk = (list: lsp.DocumentSymbol[], depth: number) => {
    for (const s of list) {
      out.push({ name: s.name, detail: s.detail, kind: kindOf(s.kind, s.name), line: s.selectionRange.start.line + 1, column: s.selectionRange.start.character + 1, depth });
      if (s.children) walk(s.children, depth + 1);
    }
  };
  if (syms.length && "range" in syms[0]!) walk(syms as lsp.DocumentSymbol[], 0);
  else for (const s of syms as lsp.SymbolInformation[]) out.push({ name: s.name, kind: kindOf(s.kind, s.name), line: s.location.range.start.line + 1, column: s.location.range.start.character + 1, depth: 0 });
  return out;
}

/** Headings, `#let` bindings and labels read straight from the syntax tree (works without a language server). */
export function outlineFromSyntax(view: EditorView): OutlineItem[] {
  const out: OutlineItem[] = [];
  const { state } = view;
  syntaxTree(state).iterate({
    enter(n) {
      if (n.name === "Heading") {
        const line = state.doc.lineAt(n.from);
        const m = /^(=+)\s*(.*)$/.exec(line.text);
        if (m && m[2]) out.push({ name: m[2].replace(/<[^>]*>\s*$/, "").trim(), kind: "heading", line: line.number, column: 1, depth: m[1]!.length - 1 });
        return false;
      }
      if (n.name === "LetBinding") {
        const text = state.sliceDoc(n.from, Math.min(n.to, n.from + 120));
        const m = /^let\s+([A-Za-z_][\w-]*)\s*(\()?/.exec(text);
        if (m) { const line = state.doc.lineAt(n.from); out.push({ name: m[1]!, kind: m[2] ? "function" : "variable", line: line.number, column: 1, depth: 0 }); }
        return false;
      }
      if (n.name === "Label") {
        const line = state.doc.lineAt(n.from);
        out.push({ name: state.sliceDoc(n.from, n.to), kind: "label", line: line.number, column: n.from - line.from + 1, depth: 0 });
      }
      return undefined;
    },
  });
  return out;
}

export async function refreshOutline(view: EditorView) {
  const p = plugin(view);
  const set = useLsp.getState().set;
  if (p && useLsp.getState().status === "ready" && hasCap(p, "documentSymbolProvider")) {
    try {
      p.client.sync();
      const res = await p.client.request<lsp.DocumentSymbolParams, (lsp.DocumentSymbol | lsp.SymbolInformation)[] | null>("textDocument/documentSymbol", { textDocument: { uri: p.uri } });
      const items = res ? flattenSymbols(res) : [];
      if (items.length) { set({ outline: items, outlineSource: "lsp" }); return; }
    } catch { /* fall back to the syntax tree */ }
  }
  set({ outline: outlineFromSyntax(view), outlineSource: "syntax" });
}

/* ------------------------------------------------------------ references */

export const findReferencesCommand: Command = (view) => {
  const head = view.state.selection.main.head;
  const p = plugin(view);
  // labels and citation keys: our own index backs up the language server (tinymist knows nothing about bibliography keys)
  const fallback = () => {
    const r = indexReferences(view, head);
    if (r) useLsp.getState().set({ references: r }); else toast.info("No references found");
  };
  if (!p || !hasCap(p, "referencesProvider")) { if (indexReferences(view, head)) fallback(); else toast.info("References need the language server", "It isn’t connected right now."); return true; }
  p.client.sync();
  const word = view.state.wordAt(head);
  const query = word ? view.state.sliceDoc(word.from, word.to) : "symbol";
  void p.client.request<lsp.ReferenceParams, lsp.Location[] | null>("textDocument/references", {
    textDocument: { uri: p.uri }, position: p.toPosition(head), context: { includeDeclaration: true },
  }).then((locs) => {
    const hits: ReferenceHit[] = [];
    for (const loc of locs ?? []) {
      const path = uriToPath(loc.uri);
      if (!path) continue;
      const text = textOf(path, view, p.uri === loc.uri);
      hits.push({ path, line: loc.range.start.line + 1, column: loc.range.start.character + 1, text: text?.line(loc.range.start.line + 1).text.trim() ?? "" });
    }
    if (!hits.length) { fallback(); return; }
    useLsp.getState().set({ references: { query, hits } });
  }, (e: unknown) => { if (indexReferences(view, head)) fallback(); else p.reportError("Finding references failed", e); });
  return true;
};

function textOf(path: string, view: EditorView, isActive: boolean): Text | null {
  if (isActive) return view.state.doc;
  const yt = currentSession.get() && getFiles(currentSession.get()!.doc).get(path);
  return yt ? Text.of(yt.toString().split("\n")) : null;
}

/* ---------------------------------------------------------------- rename */

export const renameRequest = { open: null as null | ((word: string) => void) };

export const renameCommand: Command = (view) => {
  const p = plugin(view);
  const w = view.state.wordAt(view.state.selection.main.head);
  if (!p || !w || !hasCap(p, "renameProvider")) { toast.info("Rename needs the language server", "It isn’t connected right now."); return true; }
  renameRequest.open?.(view.state.sliceDoc(w.from, w.to));
  return true;
};

export async function performRename(newName: string): Promise<void> {
  const view = editorBridge.view;
  const p = view && plugin(view);
  if (!view || !p) return;
  p.client.sync();
  try {
    const edit = await p.client.request<lsp.RenameParams, lsp.WorkspaceEdit | null>("textDocument/rename", {
      textDocument: { uri: p.uri }, position: p.toPosition(view.state.selection.main.head), newName,
    });
    if (edit) applyWorkspaceEdit(edit, view, p.uri);
  } catch (e) { p.reportError("Rename failed", e); }
}

function applyWorkspaceEdit(edit: lsp.WorkspaceEdit, view: EditorView, activeUri: string) {
  const changes: Record<string, lsp.TextEdit[]> = { ...(edit.changes ?? {}) };
  for (const dc of edit.documentChanges ?? []) if ("textDocument" in dc) changes[dc.textDocument.uri] = [...(changes[dc.textDocument.uri] ?? []), ...dc.edits.filter((e): e is lsp.TextEdit => "range" in e)];
  let count = 0;
  for (const [uri, edits] of Object.entries(changes)) {
    if (!edits.length) continue;
    count += edits.length;
    if (uri === activeUri) {
      view.dispatch({ changes: edits.map((e) => ({ from: offset(view.state.doc, e.range.start), to: offset(view.state.doc, e.range.end), insert: e.newText })), userEvent: "rename" });
      continue;
    }
    const path = uriToPath(uri);
    const session = currentSession.get();
    const ytext = path && session ? getFiles(session.doc).get(path) : null;
    if (!ytext || !session) continue;
    const doc = Text.of(ytext.toString().split("\n"));
    const sorted = edits.map((e) => ({ from: offset(doc, e.range.start), to: offset(doc, e.range.end), insert: e.newText })).sort((a, b) => b.from - a.from);
    session.doc.transact(() => { for (const e of sorted) { ytext.delete(e.from, e.to - e.from); if (e.insert) ytext.insert(e.from, e.insert); } }, "rename");
  }
  toast.success(`Renamed ${count} occurrence${count === 1 ? "" : "s"}`);
}

const offset = (doc: Text, pos: lsp.Position) => {
  const line = doc.line(Math.min(doc.lines, pos.line + 1));
  return Math.min(line.to, line.from + pos.character);
};

/* ----------------------------------------------------------- code actions */

export const quickFixCommand: Command = (view) => {
  const p = plugin(view);
  if (!p || !hasCap(p, "codeActionProvider")) { toast.info("Quick fixes need the language server"); return true; }
  p.client.sync();
  const sel = view.state.selection.main;
  const coords = view.coordsAtPos(sel.head);
  const range = { start: p.toPosition(sel.from), end: p.toPosition(sel.to) };
  void p.client.request<lsp.CodeActionParams, (lsp.CodeAction | lsp.Command)[] | null>("textDocument/codeAction", {
    textDocument: { uri: p.uri }, range, context: { diagnostics: [] },
  }).then((actions) => {
    const items = (actions ?? []).filter((a): a is lsp.CodeAction => "title" in a && !!(a as lsp.CodeAction).edit).map((a) => ({
      title: a.title,
      apply: () => a.edit && applyWorkspaceEdit(a.edit, view, p.uri),
    }));
    if (!items.length) { toast.info("No quick fixes here"); return; }
    useLsp.getState().set({ quickFixes: { x: coords?.left ?? 200, y: (coords?.bottom ?? 200) + 4, items } });
  }, (e: unknown) => p.reportError("Quick fix failed", e));
  return true;
};

export function openProjectFile(path: string, line?: number, column?: number) {
  useWorkspace.getState().goto({ path, line: line ?? 1, column: column ?? 1 });
}
