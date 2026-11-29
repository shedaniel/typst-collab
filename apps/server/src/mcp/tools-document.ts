import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { DocumentIndex } from "../context";
import { defineTool, PROJECT_ARG, resolveProject, ToolError, type McpDeps } from "./helpers";
import { describeDiagnostics } from "./tools-compile";

const MAX_LISTED = 200;
const q = (s: string | null, n = 120) => (s ? ` "${s.length > n ? `${s.slice(0, n - 1)}…` : s}"` : "");
const src = (x: { file?: string; line?: number }) => (x.file ? `  ${x.file}:${x.line}` : "");
const pages = (ps: number[]) => [...new Set(ps)].sort((a, b) => a - b).join(", ");

type Label = DocumentIndex["labels"][number];

export function formatLabel(l: Label, index: DocumentIndex, withRefs: boolean): string {
  const head = `<${l.label}>  ${l.kind}${l.numbering ? ` ${l.numbering}` : ""}  page ${l.page}${src(l)}${q(l.text)}${l.count > 1 ? `  (label used on ${l.count} elements; first shown)` : ""}`;
  if (!withRefs) return head;
  const uses = index.refSources[l.label] ?? [];
  const refPages = l.refs.map((r) => r.page);
  if (!refPages.length && !uses.length) return `${head}\n  not referenced`;
  return `${head}\n  referenced${refPages.length ? ` on page${refPages.length === 1 ? "" : "s"} ${pages(refPages)}` : ""}${uses.length ? ` from ${uses.slice(0, 10).map((u) => `${u.file}:${u.line}`).join(", ")}${uses.length > 10 ? ", …" : ""}` : ""}`;
}

export function registerDocumentTools(server: McpServer, deps: McpDeps): void {
  const { compile, store } = deps.ctx;
  const project = z.string().describe(PROJECT_ARG);
  const main = z.string().optional().describe("Compile this file instead of the project's main file.");

  async function index(projectId: string, entry?: string): Promise<DocumentIndex> {
    const r = await compile.documentIndex(projectId, entry);
    if (!r.ok) throw new ToolError(`The document must compile to compute page numbers:\n${await describeDiagnostics(r.result, (path) => store.readText(projectId, path))}`);
    return r.index;
  }

  defineTool(server, "locate", {
    title: "Locate labels / find pages",
    description:
      "Find where things are in the COMPILED document: for a label (e.g. `fig:results`, with or without `<>`/`@`) returns the element kind (heading, figure (image/table/raw), equation, …), its number, caption or heading text, " +
      "the PAGE it lands on (physical page, 1-based, as in the PDF and render_page), the file:line where it is defined, and the pages + source lines of every `@ref` to it. " +
      "`query` searches labels, captions and headings (case-insensitive); with neither, all labels are listed. Use render_page with the page number to look at it.",
    inputSchema: {
      project,
      label: z.string().optional().describe("Label name, e.g. `fig:cat` or `<fig:cat>`."),
      query: z.string().optional().describe("Text to search in labels, captions and headings."),
      main,
    },
    annotations: { readOnlyHint: true },
  }, async ({ project: ref, label, query, main: entry }) => {
    const p = await resolveProject(deps.ctx, ref);
    const idx = await index(p.id, entry);
    const head = `"${p.name}" has ${idx.pageCount} page${idx.pageCount === 1 ? "" : "s"}.`;
    if (label) {
      const name = label.trim().replace(/^[@<]/, "").replace(/>$/, "");
      const l = idx.labels.find((x) => x.label === name);
      if (!l) {
        const lower = name.toLowerCase();
        const prefix = lower.includes(":") ? lower.slice(0, lower.indexOf(":") + 1) : null;
        const tail = lower.split(":").pop()!;
        const similar = idx.labels
          .filter((x) => { const l = x.label.toLowerCase(); return (prefix && l.startsWith(prefix)) || l.includes(tail) || tail.includes(l); })
          .slice(0, 10).map((x) => `<${x.label}>`);
        const uses = idx.refSources[name];
        throw new ToolError(`No element with label <${name}> in the compiled document${uses ? ` (it is referenced at ${uses.map((u) => `${u.file}:${u.line}`).join(", ")}, so it may be a bibliography key or undefined)` : ""}.${similar.length ? ` Similar labels: ${similar.join(", ")}.` : ""} Use locate without arguments to list all labels.`);
      }
      return `${head}\n${formatLabel(l, idx, true)}`;
    }
    if (query) {
      const needle = query.toLowerCase();
      const labels = idx.labels.filter((l) => l.label.toLowerCase().includes(needle) || (l.text ?? "").toLowerCase().includes(needle));
      const heads = idx.headings.filter((h) => h.text.toLowerCase().includes(needle) && !labels.some((l) => l.label === h.label));
      if (!labels.length && !heads.length) return `${head}\nNothing matches ${JSON.stringify(query)} in labels, captions or headings.`;
      return [head, ...labels.slice(0, MAX_LISTED).map((l) => formatLabel(l, idx, true)), ...heads.slice(0, 50).map((h) => `heading${h.numbering ? ` ${h.numbering}` : ""}${q(h.text)}  page ${h.page}${src(h)}`)].join("\n");
    }
    if (!idx.labels.length) return `${head}\nNo labelled elements. Add labels like \`<fig:x>\` after a figure to reference it with @fig:x.`;
    return `${head} ${idx.labels.length} labelled element${idx.labels.length === 1 ? "" : "s"}:\n${idx.labels.slice(0, MAX_LISTED).map((l) => formatLabel(l, idx, false)).join("\n")}${idx.labels.length > MAX_LISTED ? `\n… ${idx.labels.length - MAX_LISTED} more; use query` : ""}`;
  });

  defineTool(server, "document_outline", {
    title: "Document outline",
    description: "Headings of the compiled document in order, with level (indentation), numbering, the page each starts on and its file:line in the sources. Good for orientation in long or multi-file documents.",
    inputSchema: { project, maxLevel: z.number().int().min(1).max(6).optional().describe("Only headings up to this level."), main },
    annotations: { readOnlyHint: true },
  }, async ({ project: ref, maxLevel, main: entry }) => {
    const p = await resolveProject(deps.ctx, ref);
    const idx = await index(p.id, entry);
    const hs = idx.headings.filter((h) => !maxLevel || h.level <= maxLevel);
    const head = `"${p.name}": ${idx.pageCount} page${idx.pageCount === 1 ? "" : "s"}, ${hs.length} heading${hs.length === 1 ? "" : "s"}`;
    if (!hs.length) return `${head}.`;
    return `${head}:\n${hs.slice(0, 500).map((h) => `${"  ".repeat(h.level - 1)}${h.numbering ? `${h.numbering} ` : ""}${h.text}  (p. ${h.page}${h.file ? `, ${h.file}:${h.line}` : ""}${h.label ? `, <${h.label}>` : ""})`).join("\n")}`;
  });
}
