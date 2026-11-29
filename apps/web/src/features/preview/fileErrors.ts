import type { Diagnostic } from "@typst-collab/shared";

/**
 * typst.ts reports file-system trouble with the wrong words. A path the virtual file system does not hold falls
 * through to its real-file access model, so `#include`/`#read` of a missing path says
 * "failed to load file (access denied), hints: cannot read file outside of project root...". This turns those into
 * what the Typst CLI would say, and names assets whose bytes are missing from storage.
 */

export interface FileErrorContext {
  /** Every path that exists in the project (sources and assets). */
  known: Set<string>;
  /** Assets whose content could not be fetched (blob missing in storage). */
  missing: Set<string>;
  /** Text of the sources, used to find who references a path. */
  sources: Map<string, string>;
}

const ACCESS_DENIED = /failed to load file|access denied|outside of project root/i;
const NOT_FOUND = /^file not found \(searched at (.+)\)\s*$/i;
export const MISSING_ASSET = /^Asset "(.+)" is missing from storage/;

/** `Asset "images/logo.png" is missing from storage. Re-upload it to restore the preview.` */
export const missingAssetMessage = (path: string) => `Asset "${path}" is missing from storage. Re-upload it to restore it.`;
export const missingAssetOf = (message: string): string | null => MISSING_ASSET.exec(message)?.[1] ?? null;

/** Resolves a path as Typst does: `/x` from the project root, anything else from the referencing file's folder. null = escapes the root. */
export function resolveProjectPath(from: string, ref: string): string | null {
  const parts: string[] = ref.startsWith("/") ? [] : from.split("/").slice(0, -1);
  for (const seg of ref.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") { if (!parts.length) return null; parts.pop(); } else parts.push(seg);
  }
  return parts.length ? parts.join("/") : null;
}

/** Calls that take a file path as their first (string) argument. */
const PATH_CALL = /#?\b(?:image|read|csv|json|yaml|toml|xml|cbor|bibliography|pdf|include|import)\b\s*\(?\s*\[?\s*"((?:[^"\\\n]|\\.)*)"/g;

export interface PathRef { file: string; line: number; column: number; endColumn: number; path: string }

/** Every file path a source mentions in image/include/import/read-style calls, resolved against the referencing file. */
export function pathReferences(sources: Map<string, string>): PathRef[] {
  const out: PathRef[] = [];
  for (const [file, text] of sources) {
    if (!file.endsWith(".typ")) continue;
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      PATH_CALL.lastIndex = 0;
      for (let m = PATH_CALL.exec(line); m; m = PATH_CALL.exec(line)) {
        const lit = m[1]!;
        if (lit.startsWith("@")) continue; // packages
        const path = resolveProjectPath(file, lit.replace(/\\(.)/g, "$1"));
        if (!path) continue;
        const col = m.index + m[0].lastIndexOf('"' + lit + '"') + 1;
        out.push({ file, line: i + 1, column: col, endColumn: col + lit.length + 2, path });
      }
    }
  }
  return out;
}

const stripRoot = (p: string) => p.replace(/^\/?project\//, "").replace(/^\/+/, "");

/** Typst's own "file not found (searched at /project/x)" without the server's directory, as the CLI would word it. */
export function tidyNotFound(d: Diagnostic): Diagnostic {
  const nf = NOT_FOUND.exec(d.message);
  return nf ? { ...d, message: `file not found: ${stripRoot(nf[1]!)}` } : d;
}

export function explainFileErrors(diags: Diagnostic[], ctx: FileErrorContext): Diagnostic[] {
  let refs: PathRef[] | null = null;
  const refsOnce = () => (refs ??= pathReferences(ctx.sources));
  const out: Diagnostic[] = [];
  const seen = new Set<string>();
  const push = (d: Diagnostic) => {
    const k = `${d.file}:${d.line}:${d.column}:${d.message}`;
    if (!seen.has(k)) { seen.add(k); out.push(d); }
  };

  for (const d of diags) {
    if (d.severity !== "error") { push(d); continue; }
    const nf = NOT_FOUND.exec(d.message);
    if (nf) {
      const path = stripRoot(nf[1]!);
      push(ctx.missing.has(path) ? { ...d, message: missingAssetMessage(path) } : tidyNotFound(d));
      continue;
    }
    if (!ACCESS_DENIED.test(d.message)) { push(d); continue; }
    // The span of this error is detached (it points at line 1), so find the callers ourselves.
    const hits = refsOnce().filter((r) => ctx.missing.has(r.path) || !ctx.known.has(r.path));
    if (hits.length) {
      for (const r of hits) {
        push({ file: r.file, line: r.line, column: r.column, endLine: r.line, endColumn: r.endColumn, severity: "error", message: ctx.missing.has(r.path) ? missingAssetMessage(r.path) : `file not found: ${r.path}` });
      }
    } else if (ctx.missing.size) {
      for (const p of ctx.missing) push({ ...d, message: missingAssetMessage(p), hints: undefined });
    } else push(d);
  }
  return out;
}
