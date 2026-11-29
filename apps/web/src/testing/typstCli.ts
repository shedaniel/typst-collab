/**
 * Test-only helper: compiles Typst source with the repo's pinned CLI (`.tools/typst`, same language version as the
 * browser compiler) and returns its diagnostics. Never imported by app code.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(__dirname, "../../../..");
export const TYPST_BIN = process.env.TYPST_BIN ?? join(ROOT, ".tools/typst");
export const hasTypst = existsSync(TYPST_BIN);

export interface CliDiagnostic { line: number; column: number; severity: "error" | "warning"; message: string }
export interface CliResult { ok: boolean; diagnostics: CliDiagnostic[]; raw: string }

/** Compile `main` (plus optional extra files) to PDF in a scratch directory. */
export function compileTypst(main: string, files: Record<string, string> = {}): CliResult {
  const dir = mkdtempSync(join(tmpdir(), "typst-test-"));
  try {
    writeFileSync(join(dir, "main.typ"), main);
    for (const [p, t] of Object.entries(files)) writeFileSync(join(dir, p), t);
    const r = spawnSync(TYPST_BIN, ["compile", "--diagnostic-format", "short", "main.typ", "out.pdf"], { cwd: dir, encoding: "utf8", timeout: 60_000 });
    const raw = `${r.stdout ?? ""}${r.stderr ?? ""}`;
    const diagnostics: CliDiagnostic[] = [];
    for (const m of raw.matchAll(/^(?:.*?)main\.typ:(\d+):(\d+): (error|warning): (.*)$/gm)) {
      diagnostics.push({ line: Number(m[1]), column: Number(m[2]), severity: m[3] as "error" | "warning", message: m[4]! });
    }
    return { ok: r.status === 0, diagnostics, raw };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const typstVersion = () => (hasTypst ? execFileSync(TYPST_BIN, ["--version"], { encoding: "utf8" }).trim() : null);
