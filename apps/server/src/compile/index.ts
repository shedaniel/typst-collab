import { zipSync, type Zippable } from "fflate";
import type { Context } from "hono";
import type { PdfExportOptions, PdfStandard } from "@typst-collab/shared";
import type { CompileOptions, CompileOutput, Mount } from "../context";
import { NotFoundError, ValidationError } from "../core/errors";
import { expandPageRanges } from "./capabilities";

export { createCompileService, typstVersion } from "./service";

const HEADER_LIMIT = 6000;

/** Header values must be ASCII; JSON escapes keep the payload lossless. */
function asciiJson(value: unknown): string {
  return JSON.stringify(value).replace(/[\u007f-￿]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** Diagnostics as an HTTP header, dropping trailing entries until it fits typical proxy limits. */
function diagnosticsHeader(out: CompileOutput): string {
  const r = out.result;
  let n = r.diagnostics.length;
  let text = asciiJson({ ...r, diagnostics: r.diagnostics.slice(0, n) });
  while (text.length > HEADER_LIMIT && n > 0) {
    n = Math.floor(n / 2);
    text = asciiJson({ ...r, diagnostics: r.diagnostics.slice(0, n), truncated: true });
  }
  return text;
}

function safeFilename(name: string, ext: string): string {
  const base = name.replace(/[^\p{L}\p{N}._ -]+/gu, "_").replace(/^[.\s]+|[\s]+$/g, "").slice(0, 100) || "project";
  return `${base}.${ext}`;
}

function contentDisposition(name: string, ext: string): string {
  const full = safeFilename(name, ext);
  const ascii = full.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "'");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(full)}`;
}

function parseInt10(v: string | undefined): number | undefined {
  if (v === undefined || v === "") return undefined;
  const n = Number(v);
  return Number.isInteger(n) ? n : NaN;
}

/** tagged: true/false, "1"/"0", "true"/"false", "yes"/"no"; undefined when absent. */
function parseBool(v: unknown, name: string): boolean | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v === "boolean") return v;
  if (typeof v === "string" && /^(1|true|yes|on)$/i.test(v)) return true;
  if (typeof v === "string" && /^(0|false|no|off)$/i.test(v)) return false;
  throw new ValidationError(`"${name}" must be a boolean (1/0/true/false)`);
}

/** PdfExportOptions from query params or a JSON body (`standard`, `tagged`, `pages` at top level or under `pdf`). */
function pdfOptions(src: Record<string, unknown>): PdfExportOptions | undefined {
  const nested = (src.pdf && typeof src.pdf === "object" ? src.pdf : {}) as Record<string, unknown>;
  const standard = nested.standard ?? src.standard;
  const tagged = parseBool(nested.tagged ?? src.tagged, "tagged");
  const pages = nested.pages ?? (typeof src.pages === "string" ? src.pages : Array.isArray(src.pages) ? src.pages.join(",") : undefined);
  if (standard !== undefined && standard !== "" && typeof standard !== "string") throw new ValidationError(`"standard" must be a string such as "a-2b"`);
  if (pages !== undefined && typeof pages !== "string") throw new ValidationError(`"pages" must be a page range string such as "1-3,5"`);
  const out: PdfExportOptions = {};
  if (standard) out.standard = (standard as string).trim().toLowerCase() as PdfStandard;
  if (tagged !== undefined) out.tagged = tagged;
  if (pages && pages.trim()) out.pages = pages;
  return Object.keys(out).length ? out : undefined;
}

export const mount: Mount = (app, ctx) => {
  const { compile, store } = ctx;

  const failed = (c: Context, out: CompileOutput) => c.json(out.result, 422, { "X-Typst-Diagnostics": diagnosticsHeader(out) });

  app.post("/api/projects/:id/compile", async (c) => {
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const format = body?.format;
    if (format !== "pdf" && format !== "png" && format !== "svg") throw new ValidationError(`"format" must be one of pdf, png, svg`);
    let pages = body?.pages;
    if (typeof pages === "string" && format !== "pdf") pages = expandPageRanges(pages, 200);
    if (pages !== undefined && typeof pages !== "string" && !(Array.isArray(pages) && pages.every((p) => Number.isInteger(p) && p >= 1))) {
      throw new ValidationError(`"pages" must be an array of 1-based page numbers or a range string such as "1-3,5"`);
    }
    const ppi = body?.ppi;
    if (ppi !== undefined && (typeof ppi !== "number" || !(ppi > 0))) throw new ValidationError(`"ppi" must be a positive number`);
    const main = typeof body?.main === "string" ? body.main : undefined;
    const opts: CompileOptions = format === "pdf"
      ? { format, ppi: ppi as number | undefined, main, pdf: pdfOptions({ ...body, pages }) }
      : { format, pages: pages as number[] | undefined, ppi: ppi as number | undefined, main };

    const out = await compile.compile(c.req.param("id"), { ...opts, signal: c.req.raw.signal });
    if (!out.files) return failed(c, out);
    const header = { "X-Typst-Diagnostics": diagnosticsHeader(out), "Cache-Control": "no-store" };
    if (c.req.query("json") === "1" || (format !== "pdf" && out.files.length !== 1)) {
      return c.json(
        { result: out.result, files: out.files.map((f) => ({ name: f.name, mime: f.mime, data: Buffer.from(f.data).toString("base64") })) },
        200,
        header,
      );
    }
    const file = out.files[0]!;
    return new Response(file.data, { headers: { ...header, "Content-Type": file.mime, "Content-Length": String(file.data.byteLength) } });
  });

  app.get("/api/projects/:id/export.pdf", async (c) => {
    const id = c.req.param("id");
    const project = await store.getProject(id);
    if (!project) throw new NotFoundError(`Project "${id}" not found`);
    const out = await compile.compile(id, { format: "pdf", main: c.req.query("main"), pdf: pdfOptions(c.req.query()), signal: c.req.raw.signal });
    if (!out.files) return failed(c, out);
    const file = out.files[0]!;
    return new Response(file.data, {
      headers: {
        "Content-Type": file.mime,
        "Content-Length": String(file.data.byteLength),
        "Content-Disposition": contentDisposition(project.name, "pdf"),
        "X-Typst-Diagnostics": diagnosticsHeader(out),
        "Cache-Control": "no-store",
      },
    });
  });

  app.get("/api/projects/:id/export-options", async (c) => {
    if (!(await store.getProject(c.req.param("id")))) throw new NotFoundError("Project not found");
    return c.json(await compile.exportCapabilities());
  });

  for (const format of ["png", "svg"] as const) {
    app.get(`/api/projects/:id/export.${format}.zip`, async (c) => {
      const id = c.req.param("id");
      const project = await store.getProject(id);
      if (!project) throw new NotFoundError(`Project "${id}" not found`);
      const ppi = parseInt10(c.req.query("ppi"));
      if (Number.isNaN(ppi)) throw new ValidationError(`"ppi" must be an integer`);
      const range = c.req.query("pages");
      const pages = range ? expandPageRanges(range, 200) : undefined;
      const out = await compile.compile(id, { format, ppi, pages, main: c.req.query("main"), signal: c.req.raw.signal });
      if (!out.files) return failed(c, out);
      if (out.files.length === 0) throw new NotFoundError("No pages to export");
      const width = String(out.result.pageCount ?? out.files.length).length;
      const entries: Zippable = {};
      for (const f of out.files) {
        const n = /^page-(\d+)\./.exec(f.name)?.[1] ?? "1";
        entries[`page-${n.padStart(Math.max(2, width), "0")}.${format}`] = [f.data, { level: format === "png" ? 0 : 6 }];
      }
      const zip = zipSync(entries);
      return new Response(zip, {
        headers: {
          "Content-Type": "application/zip",
          "Content-Length": String(zip.byteLength),
          "Content-Disposition": contentDisposition(`${project.name}-${format}`, "zip"),
          "X-Typst-Diagnostics": diagnosticsHeader(out),
          "Cache-Control": "no-store",
        },
      });
    });
  }

  app.get("/api/projects/:id/check", async (c) => c.json(await compile.check(c.req.param("id"), c.req.query("main"), c.req.raw.signal)));

  app.get("/api/projects/:id/pages/:file", async (c) => {
    const m = /^(\d+)\.png$/.exec(c.req.param("file"));
    if (!m || Number(m[1]) < 1) throw new NotFoundError("Use /pages/<n>.png with n >= 1");
    const ppi = parseInt10(c.req.query("ppi"));
    if (Number.isNaN(ppi)) throw new ValidationError(`"ppi" must be an integer`);
    const out = await compile.compile(c.req.param("id"), { format: "png", pages: [Number(m[1])], ppi, main: c.req.query("main"), signal: c.req.raw.signal });
    if (!out.files) return failed(c, out);
    const file = out.files[0];
    if (!file) throw new NotFoundError(`Document has only ${out.result.pageCount ?? 0} page(s)`);
    return new Response(file.data, { headers: { "Content-Type": file.mime, "X-Typst-Diagnostics": diagnosticsHeader(out), "Cache-Control": "no-store" } });
  });
};
