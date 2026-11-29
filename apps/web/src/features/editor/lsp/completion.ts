import { insertCompletionText, snippet, type Completion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { LSPPlugin } from "@codemirror/lsp-client";
import { itemEdit, lspToSnippet, type LspCompletionDefaults, type LspCompletionItem } from "./completionEdit";

/**
 * Completion from the language server. Unlike the library's own source this honours every item's own `textEdit` range
 * (not just the first item's), applies `additionalTextEdits` for snippets too, and never doubles a sigil.
 */
const kindToType: Record<number, string> = {
  1: "text", 2: "method", 3: "function", 4: "class", 5: "property", 6: "variable", 7: "class", 8: "interface", 9: "namespace",
  10: "property", 11: "keyword", 12: "constant", 13: "constant", 14: "keyword", 15: "text", 16: "constant", 17: "text", 18: "text",
  19: "namespace", 20: "constant", 21: "constant", 22: "class", 23: "keyword", 24: "keyword", 25: "type",
};

type Result = LspCompletionItem[] | { items: LspCompletionItem[]; isIncomplete?: boolean; itemDefaults?: LspCompletionDefaults & { commitCharacters?: string[] } } | null;

export const typstServerCompletion = (context: CompletionContext): Promise<CompletionResult | null> | null => {
  const plugin = context.view && LSPPlugin.get(context.view);
  if (!plugin || !plugin.client.serverCapabilities?.completionProvider) return null;
  const triggerChar = context.state.sliceDoc(context.pos - 1, context.pos);
  const triggers = plugin.client.serverCapabilities?.completionProvider?.triggerCharacters;
  const reason = context.explicit ? "invoked" : triggers?.includes(triggerChar) ? "trigger" : /[a-zA-Z_]/.test(triggerChar) ? "identifier" : null;
  if (!reason) return null;
  plugin.client.sync();
  const params = {
    position: plugin.toPosition(context.pos),
    textDocument: { uri: plugin.uri },
    context: reason === "trigger" ? { triggerKind: 2, triggerCharacter: triggerChar } : { triggerKind: 1 },
  };
  context.addEventListener("abort", () => plugin.client.cancelRequest(params));
  return plugin.client.request<typeof params, Result>("textDocument/completion", params).then((res) => {
    if (!res) return null;
    const list = Array.isArray(res) ? { items: res, isIncomplete: false, itemDefaults: undefined } : res;
    const doc = context.state.doc;
    const word = context.state.wordAt(context.pos);
    const ec = {
      pos: context.pos,
      wordStart: word && word.from <= context.pos ? word.from : context.pos,
      offsetAt: (p: { line: number; character: number }) => {
        if (p.line < 0 || p.line >= doc.lines) return null;
        const line = doc.line(p.line + 1);
        return Math.min(line.from + p.character, line.to);
      },
      sliceDoc: (a: number, b: number) => context.state.sliceDoc(a, b),
    };
    const edits = list.items.map((item) => itemEdit(item, list.itemDefaults, ec));
    const from = edits[0]?.from ?? context.pos;
    const options = list.items.map((item, i): Completion => {
      const e = edits[i]!;
      const dFrom = e.from - from, dTo = e.to - context.pos;
      const opt: Completion = { label: item.filterText || item.label, displayLabel: item.label, type: item.kind ? kindToType[item.kind] : undefined };
      if (item.detail) opt.detail = item.detail;
      if (item.sortText) opt.sortText = item.sortText;
      opt.apply = (view, c, rf, rt) => {
        const f = rf + dFrom, t = Math.max(f, rt + dTo);
        const extra = e.extra.filter((x) => x.to <= f || x.from >= t);
        if (e.snippet) {
          let at = f, end = t;
          if (extra.length) {
            const tr = view.state.update({ changes: extra.map((x) => ({ from: x.from, to: x.to, insert: x.text })) });
            view.dispatch(tr);
            at = tr.changes.mapPos(f, 1); end = tr.changes.mapPos(t, 1);
          }
          snippet(lspToSnippet(e.text))(view, c, at, end);
          return;
        }
        view.dispatch(insertCompletionText(view.state, e.text, f, t), extra.length ? { changes: extra.map((x) => ({ from: x.from, to: x.to, insert: x.text })), sequential: false } : {});
      };
      if (item.documentation) opt.info = () => { const el = document.createElement("div"); el.className = "cm-lsp-documentation cm-lsp-completion-documentation"; el.innerHTML = plugin.docToHTML(item.documentation as never); return el; };
      return opt;
    });
    return { from, to: context.pos, options, commitCharacters: list.itemDefaults?.commitCharacters, validFor: list.isIncomplete ? undefined : /^[\w-]*$/ };
  }, (err: unknown) => {
    if (typeof err === "object" && err && "code" in err && (err as { code: number }).code === -32800) return null;
    throw err;
  });
};
