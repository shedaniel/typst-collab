import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CompileResult, PdfStandard } from "@typst-collab/shared";
import { pdfArgs } from "../compile/capabilities";
import { z } from "zod";
import { sourceExcerpt } from "./excerpt";
import { defineTool, PROJECT_ARG, resolveProject, ToolError, type McpDeps } from "./helpers";

const MAX_DETAILED = 15;
const DEFAULT_PPI = 110;

/** Render diagnostics with `file:line:col`, a source excerpt (line +/- 1) and hints. */
export async function describeDiagnostics(result: CompileResult, readSource: (path: string) => Promise<string | null>): Promise<string> {
  const errors = result.diagnostics.filter((d) => d.severity === "error").length;
  const warnings = result.diagnostics.length - errors;
  const counts = [errors ? `${errors} error${errors === 1 ? "" : "s"}` : null, warnings ? `${warnings} warning${warnings === 1 ? "" : "s"}` : null].filter(Boolean).join(", ");
  const head = result.ok
    ? `OK: ${result.pageCount ?? "?"} page${result.pageCount === 1 ? "" : "s"}${counts ? `, ${counts}` : ""} (${result.durationMs} ms)`
    : `FAILED: ${counts || "compile error"} (${result.durationMs} ms)`;
  const sources = new Map<string, Promise<string | null>>();
  const blocks: string[] = [];
  for (const d of result.diagnostics.slice(0, MAX_DETAILED)) {
    const where = d.file ? `${d.file}:${d.line}:${d.column}` : "(project)";
    const lines = [`${d.severity} ${where}: ${d.message}`];
    if (d.file && !d.file.startsWith("@")) {
      if (!sources.has(d.file)) sources.set(d.file, readSource(d.file).catch(() => null));
      const text = await sources.get(d.file)!;
      const excerpt = text ? sourceExcerpt(text, d.line, d.column, d.endColumn) : "";
      if (excerpt) lines.push(indent(excerpt));
    }
    for (const hint of d.hints ?? []) lines.push(`  ${hint.startsWith("while ") ? "trace" : "hint"}: ${hint}`);
    blocks.push(lines.join("\n"));
  }
  if (result.diagnostics.length > MAX_DETAILED) blocks.push(`… ${result.diagnostics.length - MAX_DETAILED} more diagnostics; fix the first ones and compile again.`);
  return [head, ...blocks].join("\n\n");
}

const indent = (s: string) => s.split("\n").map((l) => `  ${l}`).join("\n");

export function registerCompileTools(server: McpServer, deps: McpDeps): void {
  const { store, compile } = deps.ctx;
  const project = z.string().describe(PROJECT_ARG);
  const main = z.string().optional().describe("Compile this file instead of the project's main file.");

  defineTool(server, "compile", {
    title: "Compile and check",
    description:
      "Compile the project with the real Typst compiler and report the outcome: OK with page count, or errors/warnings with `file:line:column`, the offending source lines (marked with ^) and Typst's hints. " +
      "Always run this after editing. Fix the FIRST error first: later ones are often consequences. Warnings (e.g. unknown font) do not stop the document. Includes the latest live edits of all collaborators.",
    inputSchema: { project, main },
    annotations: { readOnlyHint: true },
  }, async ({ project: ref, main: entry }) => {
    const p = await resolveProject(deps.ctx, ref);
    const result = await compile.check(p.id, entry);
    return describeDiagnostics(result, (path) => store.readText(p.id, path));
  });

  defineTool(server, "render_page", {
    title: "Render page as image",
    description:
      "Compile and return one page as a PNG image so you can SEE the typeset result (layout, figures, tables, math, overflow). " +
      `\`ppi\` controls resolution (default ${DEFAULT_PPI}; use 150-200 to read small text, 60-80 for a quick overview). Call repeatedly with \`page\` to inspect other pages; the text part tells you the total page count. ` +
      "If compilation fails you get the diagnostics instead of an image.",
    inputSchema: {
      project,
      page: z.number().int().min(1).optional().describe("1-based page number (default 1)."),
      ppi: z.number().int().min(30).max(300).optional().describe(`Pixels per inch (default ${DEFAULT_PPI}).`),
      main,
    },
    annotations: { readOnlyHint: true },
  }, async ({ project: ref, page, ppi, main: entry }) => {
    const p = await resolveProject(deps.ctx, ref);
    const wanted = page ?? 1;
    const out = await compile.compile(p.id, { format: "png", pages: [wanted], ppi: ppi ?? DEFAULT_PPI, main: entry });
    if (!out.files) {
      return { isError: true, content: [{ type: "text", text: `Cannot render: ${await describeDiagnostics(out.result, (path) => store.readText(p.id, path))}` }] };
    }
    const file = out.files[0];
    if (!file) {
      // An out-of-range `--pages` selection produces no output file, so the page count is unknown here: ask a check.
      const total = out.result.pageCount ?? (await compile.check(p.id, entry)).pageCount ?? 0;
      throw new ToolError(`The document has ${total} page${total === 1 ? "" : "s"}; page ${wanted} does not exist.`);
    }
    const warnings = out.result.diagnostics.length ? `\n${await describeDiagnostics(out.result, (path) => store.readText(p.id, path))}` : "";
    return {
      content: [
        { type: "text", text: `Page ${wanted} of ${out.result.pageCount ?? "?"} at ${ppi ?? DEFAULT_PPI} ppi.${warnings}` },
        { type: "image", data: Buffer.from(file.data).toString("base64"), mimeType: file.mime },
      ],
    };
  });

  defineTool(server, "export_pdf", {
    title: "Export PDF",
    description:
      "Get the download link of the compiled PDF (`<server>/api/projects/<id>/export.pdf`). The link compiles on demand each time it is opened. This tool first checks that the document compiles and reports problems. " +
      "Optional: `standard` enforces a PDF standard (e.g. `a-2b` for archival PDF/A, `ua-1` for accessible PDF/UA; the error lists what the installed Typst supports), `tagged: false` drops accessibility tags (smaller file), `pages` selects pages (e.g. `1-3,5`).",
    inputSchema: {
      project,
      main,
      standard: z.string().max(10).optional().describe("PDF standard: 1.4-2.0, a-1b, a-2b, a-2u, a-3b, a-4, ua-1, ..."),
      tagged: z.boolean().optional().describe("Tagged (accessible) PDF; default true."),
      pages: z.string().max(200).optional().describe("Page ranges, e.g. `1-3,5,8-`."),
    },
    annotations: { readOnlyHint: true },
  }, async ({ project: ref, main: entry, standard, tagged, pages }) => {
    const p = await resolveProject(deps.ctx, ref);
    // Validate the PDF options up front (throws a ValidationError with the supported standards).
    pdfArgs({ standard: standard?.trim().toLowerCase() as PdfStandard | undefined, tagged, pages }, await compile.exportCapabilities(), null);
    const result = await compile.check(p.id, entry);
    const query = new URLSearchParams();
    if (entry) query.set("main", entry);
    if (standard) query.set("standard", standard.trim().toLowerCase());
    if (tagged === false) query.set("tagged", "0");
    if (pages) query.set("pages", pages);
    const url = `${deps.publicBase}/api/projects/${p.id}/export.pdf${query.size ? `?${query}` : ""}`;
    const status = result.ok ? `The document compiles (${result.pageCount ?? "?"} pages).` : `WARNING: the document does not compile right now, so this link will return an error until it is fixed.\n${await describeDiagnostics(result, (path) => store.readText(p.id, path))}`;
    return {
      content: [
        { type: "text", text: `PDF download: ${url}\n${status}` },
        { type: "resource_link", uri: url, name: `${p.name}.pdf`, mimeType: "application/pdf" },
      ],
    };
  });
}
