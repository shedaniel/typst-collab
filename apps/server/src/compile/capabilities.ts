import { tmpdir } from "node:os";
import type { PdfExportOptions, PdfStandard } from "@typst-collab/shared";
import type { ExportCapabilities } from "../context";
import { ValidationError } from "../core/errors";
import { exec } from "./exec";

/** Every standard the contract knows, in display order. */
export const ALL_PDF_STANDARDS: readonly PdfStandard[] = [
  "1.4", "1.5", "1.6", "1.7", "2.0", "a-1b", "a-1a", "a-2b", "a-2u", "a-2a", "a-3b", "a-3u", "a-3a", "a-4", "a-4e", "a-4f", "ua-1",
];
const KNOWN = new Set<string>(ALL_PDF_STANDARDS);
/** Standards that typst refuses to combine with --no-pdf-tags. */
const TAGGED_ONLY = new Set<string>(["ua-1", "a-1a", "a-2a", "a-3a"]);
const NONE: ExportCapabilities = { standards: [], supportsTags: false, supportsPages: false };

/**
 * Parse `typst compile --help`. Handles both help styles:
 *   0.13+:  `--pdf-standard <PDF_STANDARD>` followed by `- a-2b: PDF/A-2b` lines
 *   0.12:   `[possible values: 1.7, a-2b, a-3b]`
 */
export function parseCompileHelp(help: string): ExportCapabilities {
  const found = new Set<string>();
  const at = help.indexOf("--pdf-standard");
  if (at >= 0) {
    const rest = help.slice(at + "--pdf-standard".length);
    const end = rest.search(/\n\s+(?:-\w, )?--[a-z]/);
    const section = end >= 0 ? rest.slice(0, end) : rest;
    for (const m of section.matchAll(/^\s*-\s+([0-9a-z.-]+):/gm)) found.add(m[1]!);
    const pv = /\[possible values: ([^\]]+)\]/.exec(section);
    if (pv) for (const v of pv[1]!.split(",")) found.add(v.trim());
  }
  return {
    standards: ALL_PDF_STANDARDS.filter((s) => found.has(s)),
    supportsTags: /--no-pdf-tags\b/.test(help),
    supportsPages: /--pages\b/.test(help),
  };
}

const cache = new Map<string, Promise<ExportCapabilities>>();

/** Capabilities of `bin`, parsed once per binary. Unknown/unrunnable binaries support nothing. */
export function exportCapabilities(bin: string): Promise<ExportCapabilities> {
  let c = cache.get(bin);
  if (!c) {
    c = exec(bin, ["compile", "--help"], { cwd: tmpdir(), timeoutMs: 20_000, maxBytes: 256 * 1024 }).then(
      (r) => { if (r.code === 0) return parseCompileHelp(r.stdout.toString("utf8")); cache.delete(bin); return NONE; }, // a failed probe (e.g. starved machine) is retried next time
      () => { cache.delete(bin); return NONE; },
    );
    cache.set(bin, c);
  }
  return c;
}

const RANGE = /^(\d+)(?:(-)(\d*))?$/;

/** Validate and normalize typst page ranges ("1-3, 5, 8-"). Throws ValidationError. */
export function normalizePageRanges(spec: string): string {
  const parts = spec.split(",").map((p) => p.replace(/\s+/g, "")).filter(Boolean);
  if (parts.length === 0 || parts.length > 100 || spec.length > 400) throw new ValidationError(`"pages" must look like "1-3,5,8-" (1-based page numbers and ranges)`);
  for (const p of parts) {
    const m = RANGE.exec(p);
    const a = m ? Number(m[1]) : NaN;
    const b = m?.[3] ? Number(m[3]) : undefined;
    if (!m || a < 1 || (b !== undefined && b < a)) throw new ValidationError(`Invalid page range "${p}" in "pages" (use e.g. "1-3,5,8-"; pages are 1-based)`);
  }
  return parts.join(",");
}

/** Expand closed ranges into page numbers (PNG/SVG exports); open-ended ranges are rejected. */
export function expandPageRanges(spec: string, max: number): number[] {
  const out = new Set<number>();
  for (const p of normalizePageRanges(spec).split(",")) {
    const m = RANGE.exec(p)!;
    if (m[2] && !m[3]) throw new ValidationError(`Open-ended page range "${p}" is only supported for PDF; list explicit pages`);
    const a = Number(m[1]), b = m[3] ? Number(m[3]) : a;
    for (let i = a; i <= b; i++) { out.add(i); if (out.size > max) throw new ValidationError(`At most ${max} pages can be exported at once`); }
  }
  return [...out].sort((x, y) => x - y);
}

/** Turn PdfExportOptions into typst CLI flags, validating against what the installed binary supports. */
export function pdfArgs(opts: PdfExportOptions | undefined, caps: ExportCapabilities, version: string | null): string[] {
  if (!opts) return [];
  const args: string[] = [];
  const v = version ? `typst ${version}` : "the installed typst";
  if (opts.standard !== undefined) {
    if (!KNOWN.has(opts.standard)) throw new ValidationError(`Unknown PDF standard "${opts.standard}". Known: ${ALL_PDF_STANDARDS.join(", ")}`);
    if (!caps.standards.includes(opts.standard)) {
      throw new ValidationError(
        `PDF standard "${opts.standard}" is not supported by ${v}. ${caps.standards.length ? `Supported: ${caps.standards.join(", ")}` : "This typst cannot enforce PDF standards"}`,
      );
    }
    if (TAGGED_ONLY.has(opts.standard) && opts.tagged === false) throw new ValidationError(`PDF standard "${opts.standard}" requires a tagged PDF; drop tagged=0`);
    if (TAGGED_ONLY.has(opts.standard) && opts.pages !== undefined) {
      throw new ValidationError(`PDF standard "${opts.standard}" requires a tagged PDF, but Typst cannot tag a page selection; export all pages`);
    }
    args.push("--pdf-standard", opts.standard);
  }
  if (opts.pages !== undefined) {
    if (!caps.supportsPages) throw new ValidationError(`Exporting a page selection is not supported by ${v}`);
    // Typst writes untagged PDFs for page selections ("--pages implies --no-pdf-tags").
    if (opts.tagged === true && caps.supportsTags) throw new ValidationError("Typst cannot produce a tagged PDF for a page selection; drop tagged=1 or export all pages");
    args.push("--pages", normalizePageRanges(opts.pages));
  }
  if ((opts.tagged === false || opts.pages !== undefined) && caps.supportsTags) args.push("--no-pdf-tags");
  return args;
}
