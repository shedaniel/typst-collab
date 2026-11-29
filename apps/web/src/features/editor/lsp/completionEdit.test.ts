import { describe, expect, it } from "vitest";
import { dropDuplicateSigil, itemEdit, lspToSnippet, type EditContext, type LspCompletionItem } from "./completionEdit";
import { SNIPPETS, applySnippetTemplate } from "../extensions/snippets";

/** Recorded from tinymist 0.15 (`textDocument/completion`, utf-16, snippetSupport) for the text `#set tex` with the cursor at the end. */
const SET_TEX: LspCompletionItem[] = [
  { label: "text", kind: 3, insertTextFormat: 2, textEdit: { newText: "text(${1:})", range: { start: { line: 0, character: 5 }, end: { line: 0, character: 8 } } } },
];
/** `#sho` */
const SHO: LspCompletionItem[] = [
  { label: "show rule", kind: 15, insertTextFormat: 2, textEdit: { newText: "show ${1:}", range: { start: { line: 0, character: 1 }, end: { line: 0, character: 4 } } } },
  { label: "show rule (everything)", kind: 15, insertTextFormat: 2, textEdit: { newText: "show: ${1:}", range: { start: { line: 0, character: 1 }, end: { line: 0, character: 4 } } } },
];
/** `#` then accepting `align` */
const HASH: LspCompletionItem[] = [
  { label: "align", kind: 3, insertTextFormat: 2, textEdit: { newText: "align(${1:})", range: { start: { line: 0, character: 1 }, end: { line: 0, character: 1 } } } },
];

function ctxFor(doc: string): EditContext {
  const lines = doc.split("\n");
  const starts: number[] = []; let o = 0;
  for (const l of lines) { starts.push(o); o += l.length + 1; }
  return {
    pos: doc.length,
    wordStart: doc.length - (/[\w-]*$/.exec(doc)![0].length),
    offsetAt: (p) => (p.line < lines.length ? Math.min(starts[p.line]! + p.character, starts[p.line]! + lines[p.line]!.length) : null),
    sliceDoc: (a, b) => doc.slice(a, b),
  };
}

/** Applies the edit and the snippet's default text; returns text and the first field's position. */
function accept(doc: string, item: LspCompletionItem) {
  const e = itemEdit(item, undefined, ctxFor(doc));
  const body = e.snippet ? lspToSnippet(e.text) : e.text;
  const cursor = body.search(/\$\{/);
  const plain = body.replace(/\$\{(?:(\d+)(?::([^}]*))?|([^}]*))\}/g, (_m, _n, ph, name) => ph ?? name ?? "");
  return { text: doc.slice(0, e.from) + plain + doc.slice(e.to), cursor: cursor < 0 ? null : e.from + cursor, edit: e };
}

describe("accepting server completions", () => {
  it("`#set tex` -> `#set text()` (no doubled #)", () => {
    const r = accept("#set tex", SET_TEX[0]!);
    expect(r.text).toBe("#set text()");
    expect(r.cursor).toBe(10); // inside the parentheses
  });
  it("`#sho` -> `#show `", () => expect(accept("#sho", SHO[0]!).text).toBe("#show "));
  it("`#` then `align`", () => expect(accept("#", HASH[0]!).text).toBe("#align()"));
  it("honours each item's own range, not the first item's", () => {
    const doc = "#let a = 1\n#set te";
    const other: LspCompletionItem = { label: "text", textEdit: { newText: "text", range: { start: { line: 1, character: 5 }, end: { line: 1, character: 7 } } } };
    const e = itemEdit(other, undefined, ctxFor(doc));
    expect(doc.slice(0, e.from) + e.text + doc.slice(e.to)).toBe("#let a = 1\n#set text");
  });
  it("uses insert for insert/replace edits and itemDefaults.editRange when the item has none", () => {
    const ir: LspCompletionItem = { label: "x", textEdit: { newText: "text", insert: { start: { line: 0, character: 5 }, end: { line: 0, character: 8 } }, replace: { start: { line: 0, character: 5 }, end: { line: 0, character: 8 } } } };
    expect(itemEdit(ir, undefined, ctxFor("#set tex"))).toMatchObject({ from: 5, to: 8, text: "text" });
    const dflt = itemEdit({ label: "text" }, { editRange: { start: { line: 0, character: 5 }, end: { line: 0, character: 8 } } }, ctxFor("#set tex"));
    expect(dflt).toMatchObject({ from: 5, to: 8, text: "text" });
  });
  it("collects additionalTextEdits", () => {
    const item: LspCompletionItem = { label: "x", textEdit: { newText: "x", range: { start: { line: 1, character: 0 }, end: { line: 1, character: 0 } } }, additionalTextEdits: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, newText: '#import "a.typ": x\n' }] };
    expect(itemEdit(item, undefined, ctxFor("\n")).extra).toEqual([{ from: 0, to: 0, text: '#import "a.typ": x\n' }]);
  });
});

describe("sigil safety net", () => {
  it("drops a re-typed opener only when it is already in the document", () => {
    // a server (or snippet) that sends `#set text(...)` for a range that starts after the typed `#`
    const buggy: LspCompletionItem = { label: "set text", textEdit: { newText: '#set text(size: 11pt)', range: { start: { line: 0, character: 1 }, end: { line: 0, character: 8 } } } };
    expect(accept("#set tex", buggy).text).toBe("#set text(size: 11pt)");
    // when the range covers the `#`, the item's own `#` is the replacement and stays
    const ok: LspCompletionItem = { label: "set text", textEdit: { newText: "#set text(size: 11pt)", range: { start: { line: 0, character: 0 }, end: { line: 0, character: 8 } } } };
    expect(accept("#set tex", ok).text).toBe("#set text(size: 11pt)");
  });
  it.each([["#", "#set x"], ["$", "$ x $"], ["@", "@fig"], ["<", "<lab>"], ['"', '"a.typ"']])("never doubles %s", (s, text) => {
    expect(dropDuplicateSigil(s, text)).toBe(text.slice(1));
    expect(dropDuplicateSigil(" ", text)).toBe(text);
  });
  it("leaves a lone sigil alone", () => expect(dropDuplicateSigil("#", "#")).toBe("#"));
});

describe("lspToSnippet", () => {
  it("converts fields", () => {
    expect(lspToSnippet("text(${1:size}, $2)$0")).toBe("text(${1:size}, ${2})${0}");
    expect(lspToSnippet("a${1|x,y|}b")).toBe("a${1:x}b");
    expect(lspToSnippet("cost \\$5 \\}")).toBe("cost $5 }");
    expect(lspToSnippet("f(${1:})")).toBe("f(${1})");
  });
});

describe("built-in snippets", () => {
  it("`#set tex` + `set text` snippet gives exactly one #", () => {
    const set = SNIPPETS.find((s) => s.label === "set text")!;
    expect(applySnippetTemplate(set.template, "#")).toBe(set.template.slice(1));
    expect(applySnippetTemplate(set.template, "\n")).toBe(set.template);
  });
  it("no snippet is doubled after a typed #", () => {
    for (const s of SNIPPETS) expect(applySnippetTemplate(s.template, "#").startsWith("##")).toBe(false);
  });
});
