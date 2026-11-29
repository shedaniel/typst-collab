import type { Diagnostic } from "@typst-collab/shared";

/** Shape returned by typst.ts with `diagnostics: 'full'`. */
export interface RawDiagnostic { package?: string; path?: string; severity?: string; range?: string; message?: string }

const RANGE = /^(\d+):(\d+)(?:-(\d+):(\d+))?$/;

/** Converts typst.ts diagnostics (`range: "2:9-3:15"`, root-relative path) to our wire type. */
export function normalizeDiagnostic(raw: RawDiagnostic): Diagnostic {
  const m = RANGE.exec((raw.range ?? "").trim());
  const path = (raw.path ?? "").replace(/^\/+/, "");
  const inPackage = !!raw.package;
  return {
    file: path && !inPackage ? path : null,
    line: m ? Number(m[1]) : 1,
    column: m ? Number(m[2]) : 1,
    endLine: m?.[3] ? Number(m[3]) : undefined,
    endColumn: m?.[4] ? Number(m[4]) : undefined,
    severity: raw.severity === "warning" ? "warning" : "error",
    message: inPackage ? `${raw.message ?? "error"} (in package ${raw.package}: ${path})` : raw.message ?? "Unknown error",
  };
}
