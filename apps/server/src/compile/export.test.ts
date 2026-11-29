import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { Hono } from "hono";
import type { AppContext, ExportCapabilities } from "../context";
import { AppError, ValidationError } from "../core/errors";
import { ALL_PDF_STANDARDS, exportCapabilities, expandPageRanges, normalizePageRanges, parseCompileHelp, pdfArgs } from "./capabilities";
import { mount } from "./index";
import { createCompileService } from "./service";
import { createFakeStore } from "./testing/fake-store";
import { testConfig, typstBinary } from "./testing/config";

const bin = typstBinary();
const dataDir = mkdtempSync(join(tmpdir(), "export-test-"));
const store = createFakeStore();
const config = testConfig(dataDir);
const compile = createCompileService({ config, store });
const app = new Hono();
app.onError((e, c) => (e instanceof AppError ? c.json({ error: { code: e.code, message: e.message } }, e.status as 400) : c.text(String(e), 500)));
void mount(app, { config, store, compile, identityFromRequest: () => ({ name: "t", icon: "fox", color: "#000" }) } satisfies AppContext);
let id: string;

beforeAll(async () => {
  id = (await store.createProject({ name: "Export me" })).id;
  await store.writeText(id, "main.typ", "#set page(width: 8cm, height: 5cm)\n= One\nHello\n#pagebreak()\n= Two\n#pagebreak()\n= Three\n");
});
afterAll(() => {
  store.dispose();
  rmSync(dataDir, { recursive: true, force: true });
});

const FULL: ExportCapabilities = { standards: [...ALL_PDF_STANDARDS], supportsTags: true, supportsPages: true };

describe("capability parsing", () => {
  test("0.13+ style help (list of `- value: description`)", () => {
    const help = `
      --pages <PAGES>
          Which pages to export.

      --pdf-standard <PDF_STANDARD>
          One (or multiple comma-separated) PDF standards

          Possible values:
          - 1.7:  PDF 1.7
          - a-2b: PDF/A-2b
          - ua-1: PDF/UA-1

      --no-pdf-tags
          By default ...

      --ppi <PPI>
          - 99:  not a standard
`;
    expect(parseCompileHelp(help)).toEqual({ standards: ["1.7", "a-2b", "ua-1"], supportsTags: true, supportsPages: true });
  });

  test("0.12 style help (`[possible values: ...]`) and none at all", () => {
    expect(parseCompileHelp("      --pdf-standard <PDF_STANDARD>\n          Standards\n          [possible values: 1.7, a-2b, a-3b]\n      --ppi <PPI>\n")).toEqual({
      standards: ["1.7", "a-2b", "a-3b"], supportsTags: false, supportsPages: false,
    });
    expect(parseCompileHelp("Usage: typst compile")).toEqual({ standards: [], supportsTags: false, supportsPages: false });
  });

  test.skipIf(!bin)("installed typst (.tools/typst = shipped version) is parsed fully", async () => {
    const caps = await exportCapabilities(bin!);
    expect(caps.supportsPages).toBe(true);
    expect(caps.supportsTags).toBe(true);
    for (const s of ["1.7", "2.0", "a-2b", "a-3u", "a-4", "ua-1"]) expect(caps.standards).toContain(s as never);
    expect(await exportCapabilities(bin!)).toBe(caps); // cached
  });

  test("missing binary supports nothing", async () => {
    expect(await exportCapabilities("/nonexistent/typst")).toEqual({ standards: [], supportsTags: false, supportsPages: false });
  });
});

describe("option validation", () => {
  test("pdfArgs maps options to flags", () => {
    expect(pdfArgs(undefined, FULL, "0.14.2")).toEqual([]);
    expect(pdfArgs({ standard: "a-2b" }, FULL, "0.14.2")).toEqual(["--pdf-standard", "a-2b"]);
    expect(pdfArgs({ tagged: false }, FULL, null)).toEqual(["--no-pdf-tags"]);
    expect(pdfArgs({ tagged: true }, FULL, null)).toEqual([]);
    expect(pdfArgs({ pages: " 1-3, 5 " }, FULL, null)).toEqual(["--pages", "1-3,5", "--no-pdf-tags"]);
    expect(pdfArgs({ tagged: false }, { ...FULL, supportsTags: false }, null)).toEqual([]);
  });

  test("pdfArgs rejects unsupported / contradictory options with clear messages", () => {
    const err = (f: () => unknown) => { try { f(); } catch (e) { expect(e).toBeInstanceOf(ValidationError); return (e as Error).message; } throw new Error("no error"); };
    expect(err(() => pdfArgs({ standard: "a-9" as never }, FULL, null))).toContain("Unknown PDF standard");
    expect(err(() => pdfArgs({ standard: "a-4" }, { standards: ["1.7", "a-2b"], supportsTags: false, supportsPages: true }, "0.12.0")))
      .toBe('PDF standard "a-4" is not supported by typst 0.12.0. Supported: 1.7, a-2b');
    expect(err(() => pdfArgs({ standard: "ua-1", tagged: false }, FULL, null))).toContain("requires a tagged PDF");
    expect(err(() => pdfArgs({ standard: "a-2a", pages: "1" }, FULL, null))).toContain("cannot tag a page selection");
    expect(err(() => pdfArgs({ pages: "1", tagged: true }, FULL, null))).toContain("page selection");
    expect(err(() => pdfArgs({ pages: "1" }, { ...FULL, supportsPages: false }, null))).toContain("not supported");
  });

  test("page ranges", () => {
    expect(normalizePageRanges("1-3,5,8-")).toBe("1-3,5,8-");
    for (const bad of ["", "0", "3-1", "a", "1;2", "-4", "1--2"]) expect(() => normalizePageRanges(bad)).toThrow(ValidationError);
    expect(expandPageRanges("2-4,1,3", 10)).toEqual([1, 2, 3, 4]);
    expect(() => expandPageRanges("2-", 10)).toThrow("Open-ended");
    expect(() => expandPageRanges("1-50", 10)).toThrow("At most 10");
  });
});

describe.skipIf(!bin)("export routes (real typst)", () => {
  test("GET export-options", async () => {
    const r = await app.request(`/api/projects/${id}/export-options`);
    expect(r.status).toBe(200);
    const body = (await r.json()) as ExportCapabilities;
    expect(body.standards).toContain("a-2b");
    expect(body.supportsTags).toBe(true);
    expect((await app.request(`/api/projects/nope/export-options`)).status).toBe(404);
  });

  test("export.pdf with standard, tagging and pages", async () => {
    const text = async (q: string) => {
      const r = await app.request(`/api/projects/${id}/export.pdf${q}`);
      expect(r.status).toBe(200);
      expect(r.headers.get("content-disposition")).toContain("Export me.pdf");
      return Buffer.from(await r.arrayBuffer()).toString("latin1");
    };
    const plain = await text("");
    expect(plain).toContain("StructTreeRoot");
    expect(plain).not.toContain("pdfaid");
    const pdfa = await text("?standard=a-2b&tagged=1");
    expect(pdfa).toContain("pdfaid");
    expect(await text("?tagged=0")).not.toContain("StructTreeRoot");
    const sel = await text("?pages=2-3");
    expect(/\/Type\s*\/Pages\s*\/Count\s+2/.test(sel)).toBe(true);
  });

  test("unsupported / invalid options are 400 with a clear message", async () => {
    const r = await app.request(`/api/projects/${id}/export.pdf?standard=a-9`);
    expect(r.status).toBe(400);
    expect(((await r.json()) as { error: { message: string } }).error.message).toContain("Unknown PDF standard");
    expect((await app.request(`/api/projects/${id}/export.pdf?tagged=maybe`)).status).toBe(400);
    expect((await app.request(`/api/projects/${id}/export.pdf?pages=0`)).status).toBe(400);
    expect((await app.request(`/api/projects/${id}/export.pdf?standard=ua-1&tagged=0`)).status).toBe(400);
  });

  test("POST compile accepts the same options", async () => {
    const r = await app.request(`/api/projects/${id}/compile`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ format: "pdf", pdf: { standard: "a-2b" }, pages: "1" }),
    });
    expect(r.status).toBe(200);
    const pdf = Buffer.from(await r.arrayBuffer()).toString("latin1");
    expect(pdf).toContain("pdfaid");
    expect(/\/Type\s*\/Pages\s*\/Count\s+1/.test(pdf)).toBe(true);
    const bad = await app.request(`/api/projects/${id}/compile`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ format: "pdf", standard: "x" }) });
    expect(bad.status).toBe(400);
    const png = await app.request(`/api/projects/${id}/compile?json=1`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ format: "png", pages: "2-3", ppi: 20 }) });
    expect(((await png.json()) as { files: { name: string }[] }).files.map((f) => f.name)).toEqual(["page-2.png", "page-3.png"]);
  });

  test("PNG and SVG zips of all pages", async () => {
    const png = await app.request(`/api/projects/${id}/export.png.zip?ppi=30`);
    expect(png.status).toBe(200);
    expect(png.headers.get("content-type")).toBe("application/zip");
    expect(png.headers.get("content-disposition")).toContain("Export me-png.zip");
    const files = unzipSync(new Uint8Array(await png.arrayBuffer()));
    expect(Object.keys(files)).toEqual(["page-01.png", "page-02.png", "page-03.png"]);
    expect([...files["page-01.png"]!.slice(1, 4)].map((c) => String.fromCharCode(c)).join("")).toBe("PNG");
    const svg = unzipSync(new Uint8Array(await (await app.request(`/api/projects/${id}/export.svg.zip?pages=2`)).arrayBuffer()));
    expect(Object.keys(svg)).toEqual(["page-02.svg"]);
    expect(new TextDecoder().decode(svg["page-02.svg"]!)).toContain("<svg");
    expect((await app.request(`/api/projects/${id}/export.png.zip?ppi=abc`)).status).toBe(400);
  });
});
