import type { Context } from "hono";
import type { CompileOptions, CompileOutput, Mount } from "../context";
import { NotFoundError, ValidationError } from "../core/errors";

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

export const mount: Mount = (app, ctx) => {
  const { compile, store } = ctx;

  const failed = (c: Context, out: CompileOutput) => c.json(out.result, 422, { "X-Typst-Diagnostics": diagnosticsHeader(out) });

  app.post("/api/projects/:id/compile", async (c) => {
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const format = body?.format;
    if (format !== "pdf" && format !== "png" && format !== "svg") throw new ValidationError(`"format" must be one of pdf, png, svg`);
    const pages = body?.pages;
    if (pages !== undefined && !(Array.isArray(pages) && pages.every((p) => Number.isInteger(p) && p >= 1))) {
      throw new ValidationError(`"pages" must be an array of 1-based page numbers`);
    }
    const ppi = body?.ppi;
    if (ppi !== undefined && (typeof ppi !== "number" || !(ppi > 0))) throw new ValidationError(`"ppi" must be a positive number`);
    const main = typeof body?.main === "string" ? body.main : undefined;
    const opts: CompileOptions = { format, pages: pages as number[] | undefined, ppi: ppi as number | undefined, main };

    const out = await compile.compile(c.req.param("id"), opts);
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
    const out = await compile.compile(id, { format: "pdf", main: c.req.query("main") });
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

  app.get("/api/projects/:id/check", async (c) => c.json(await compile.check(c.req.param("id"), c.req.query("main"))));

  app.get("/api/projects/:id/pages/:file", async (c) => {
    const m = /^(\d+)\.png$/.exec(c.req.param("file"));
    if (!m || Number(m[1]) < 1) throw new NotFoundError("Use /pages/<n>.png with n >= 1");
    const ppi = parseInt10(c.req.query("ppi"));
    if (Number.isNaN(ppi)) throw new ValidationError(`"ppi" must be an integer`);
    const out = await compile.compile(c.req.param("id"), { format: "png", pages: [Number(m[1])], ppi, main: c.req.query("main") });
    if (!out.files) return failed(c, out);
    const file = out.files[0];
    if (!file) throw new NotFoundError(`Document has only ${out.result.pageCount ?? 0} page(s)`);
    return new Response(file.data, { headers: { "Content-Type": file.mime, "X-Typst-Diagnostics": diagnosticsHeader(out), "Cache-Control": "no-store" } });
  });
};
