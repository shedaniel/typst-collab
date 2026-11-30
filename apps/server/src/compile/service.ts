import { mkdtemp, readdir, readFile, rm, mkdir } from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { normalizePath, type CompileResult, type Diagnostic } from "@typst-collab/shared";
import type { AppContext, CompileOptions, CompileOutput, CompileService, WorkspaceLease } from "../context";
import { AppError, ClientClosedError, NotFoundError, ValidationError } from "../core/errors";
import { exportCapabilities, pdfArgs } from "./capabilities";
import { parseDiagnostics } from "./diagnostics";
import { assembleIndex, buildProbe, PROBE_LABEL, probeLabels, scanSources } from "./locate";
import { exec } from "./exec";
import { childEnv } from "./child-env";
import { Coalescer, Semaphore } from "./sync";

export const COMPILE_TIMEOUT_MS = 30_000;
const DEFAULT_PPI = 144;
const MAX_PPI = 600;
const MAX_DIAGNOSTICS = 200;
const MAX_PAGES = 200;

const versions = new Map<string, Promise<string | null>>();

/** Version of the configured typst binary (e.g. "0.15.1"), or null when it cannot be executed. Cached per binary. */
export function typstVersion(bin = "typst"): Promise<string | null> {
  let v = versions.get(bin);
  if (!v) {
    v = exec(bin, ["--version"], { cwd: tmpdir(), timeoutMs: 20_000, maxBytes: 4096 }).then(
      (r) => { if (r.code === 0) return /(\d+\.\d+\.\d+\S*)/.exec(r.stdout.toString("utf8"))?.[1] ?? null; versions.delete(bin); return null; }, // failures are not cached
      () => { versions.delete(bin); return null; },
    );
    versions.set(bin, v);
  }
  return v;
}

const MIME = { pdf: "application/pdf", png: "image/png", svg: "image/svg+xml" } as const;

function pageSpec(pages: number[]): string {
  const sorted = [...new Set(pages)].sort((a, b) => a - b);
  if (sorted.length > MAX_PAGES) throw new ValidationError(`At most ${MAX_PAGES} pages can be exported at once`);
  if (sorted.some((p) => !Number.isInteger(p) || p < 1)) throw new ValidationError("Page numbers are 1-based integers");
  return sorted.join(",");
}

function clampPpi(ppi: number | undefined): number {
  return ppi !== undefined && Number.isFinite(ppi) ? Math.min(MAX_PPI, Math.max(10, Math.round(ppi))) : DEFAULT_PPI;
}

function pdfPageCount(pdf: Uint8Array): number | undefined {
  // Typst writes the page tree root as `<</Type/Pages/Count N/Kids[...]`; outlines also carry /Count, so anchor on /Type/Pages.
  const head = Buffer.from(pdf.buffer, pdf.byteOffset, Math.min(pdf.byteLength, 8192)).toString("latin1");
  const m = /\/Type\s*\/Pages\s*\/Count\s+(\d+)/.exec(head);
  return m ? Number(m[1]) : undefined;
}

/**
 * When assets are missing from storage (the workspace simply lacks the file) and an error already points at one of them,
 * add an explicit hint right after that error: file-not-found alone does not tell the user to re-upload.
 */
export function withMissingAssetHints(diagnostics: Diagnostic[], missing: string[]): Diagnostic[] {
  if (!missing.length) return diagnostics;
  const out: Diagnostic[] = [];
  const hinted = new Set<string>();
  for (const d of diagnostics) {
    out.push(d);
    if (d.severity !== "error") continue;
    const path = missing.find((p) => !hinted.has(p) && d.message.includes(p));
    if (!path) continue;
    hinted.add(path);
    out.push({ file: d.file, line: d.line, column: d.column, severity: "error", message: `Asset "${path}" is missing from storage — re-upload it` });
  }
  return out;
}

/** `Retry-After` of the 503 `busy` answer. */
export const BUSY_RETRY_AFTER_S = 5;

export function createCompileService(ctx: Pick<AppContext, "config" | "store">): CompileService {
  const { config, store } = ctx;
  // Bounded queue (COMPILE_QUEUE_MAX waiting / COMPILE_QUEUE_TIMEOUT_S in the queue): past either the request fails fast with 503 `busy`
  // instead of piling up minutes of work nobody waits for. Requests whose client left are dropped from the queue (see `signal`).
  const rt = config.runtime;
  const limiter = new Semaphore(Math.max(2, Math.min(4, availableParallelism())), {
    maxQueue: rt.compileQueueMax,
    maxWaitMs: rt.compileQueueTimeoutS * 1000,
    overloaded: () => new AppError(503, "busy", "The compiler is busy; try again in a few seconds", { retryAfterSec: BUSY_RETRY_AFTER_S }),
  });
  const coalescer = new Coalescer<CompileOutput>();
  type IndexResult = Awaited<ReturnType<CompileService["documentIndex"]>>;
  const indexCoalescer = new Coalescer<IndexResult>();
  /** projectId -> last document index, keyed by a hash of the sources + asset hashes + entry file. */
  const indexCache = new Map<string, { key: string; value: IndexResult }>();
  const packageDir = join(config.packageCacheDir, "typst");

  async function runTypst(projectId: string, lease: WorkspaceLease, main: string, opts: CompileOptions | null, extra: string[], missing: string[], signal?: AbortSignal): Promise<CompileOutput> {
    const out = await mkdtemp(join(tmpdir(), "typst-collab-"));
    const started = performance.now();
    try {
      const format = opts?.format ?? "pdf";
      const template = format === "pdf" ? "out.pdf" : `page-{p}-of-{t}.${format}`;
      // Font search order matters: the project's own fonts/ come first and win over the font pack on family collisions.
      const args = ["compile", "--root", ".", "--font-path", "fonts"];
      if (config.fontDir) args.push("--font-path", config.fontDir);
      args.push("--diagnostic-format", "human", "--format", format);
      if (format === "png") args.push("--ppi", String(clampPpi(opts?.ppi)));
      if (format !== "pdf" && opts?.pages?.length) args.push("--pages", pageSpec(opts.pages));
      args.push(...extra, main, join(out, template));

      await mkdir(packageDir, { recursive: true });
      const run = await exec(config.typstBin, args, {
        cwd: lease.dir,
        timeoutMs: COMPILE_TIMEOUT_MS,
        signal,
        memory: { limitMb: rt.maxCompileMemMb, kind: "compile", projectId },
        env: childEnv({ NO_COLOR: "1", TYPST_PACKAGE_CACHE_PATH: packageDir, TYPST_PACKAGE_PATH: packageDir }),
      });
      if (signal?.aborted) throw new ClientClosedError(); // every caller left while it ran: the process was killed, nothing to report

      const diagnostics = withMissingAssetHints(parseDiagnostics(run.stderr).slice(0, MAX_DIAGNOSTICS), missing);
      const scrub = (d: Diagnostic): Diagnostic => ({ ...d, message: d.message.replaceAll(`${lease.dir}/`, "") });
      const hasError = diagnostics.some((d) => d.severity === "error");
      const failed = run.code !== 0;
      if (run.memoryKilled !== undefined) {
        diagnostics.unshift({ file: null, line: 1, column: 1, severity: "error", message: `Compilation exceeded the memory limit (${rt.maxCompileMemMb} MB) and was stopped. Look for a huge range, array or repeated content, or ask the administrator to raise MAX_COMPILE_MEM_MB.` });
      } else if (run.timedOut) {
        diagnostics.unshift({ file: null, line: 1, column: 1, severity: "error", message: `Compilation timed out after ${COMPILE_TIMEOUT_MS / 1000}s` });
      } else if (failed && !hasError) {
        diagnostics.unshift({ file: null, line: 1, column: 1, severity: "error", message: run.stderr.trim().slice(0, 2000) || `typst exited with code ${run.code}` });
      }
      const result: CompileResult = { ok: !failed, diagnostics: diagnostics.map(scrub), durationMs: Math.round(performance.now() - started) };
      if (failed) return { result, files: undefined };

      const names = await readdir(out);
      const files: { name: string; mime: string; data: Uint8Array }[] = [];
      for (const name of names.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))) {
        const data = new Uint8Array(await readFile(join(out, name)));
        const page = /^page-(\d+)-of-(\d+)\./.exec(name);
        if (page) result.pageCount = Number(page[2]);
        else result.pageCount = pdfPageCount(data);
        files.push({ name: page ? `page-${page[1]}.${format}` : "output.pdf", mime: MIME[format], data });
      }
      return { result, files: opts ? files : undefined };
    } finally {
      await rm(out, { recursive: true, force: true });
    }
  }

  async function resolveMain(projectId: string, main?: string): Promise<string> {
    const project = await store.getProject(projectId);
    if (!project) throw new NotFoundError(`Project "${projectId}" not found`);
    try {
      return normalizePath(main ?? project.mainFile);
    } catch (e) {
      throw new ValidationError((e as Error).message);
    }
  }

  function job(projectId: string, main: string, opts: CompileOptions | null, extra: string[] = [], caller?: AbortSignal): Promise<CompileOutput> {
    const key = `${projectId}\0${main}\0${opts ? JSON.stringify([opts.format, opts.pages, opts.ppi, extra]) : "check"}`;
    return coalescer.run(key, async (signal) => {
      const lease = await store.acquireWorkspace(projectId);
      try {
        await lease.flush();
        const missing = (await store.missingAssets?.(projectId).catch(() => [])) ?? [];
        return await limiter.run(() => runTypst(projectId, lease, main, opts, extra, missing, signal), signal);
      } finally {
        lease.release();
      }
    }, caller);
  }

  return {
    async compile(projectId, opts) {
      const main = await resolveMain(projectId, opts.main);
      const extra = opts.format === "pdf" && opts.pdf
        ? pdfArgs(opts.pdf, await exportCapabilities(config.typstBin), await typstVersion(config.typstBin))
        : [];
      return job(projectId, main, opts, extra, opts.signal);
    },
    exportCapabilities: () => exportCapabilities(config.typstBin),
    async documentIndex(projectId, main) {
      const entry = await resolveMain(projectId, main);
      const all = await store.readAll(projectId);
      const key = new Bun.CryptoHasher("sha1").update(JSON.stringify([entry, all.files, Object.entries(all.assets).map(([p, a]) => [p, a.hash])])).digest("hex");
      const hit = indexCache.get(projectId);
      if (hit?.key === key) return hit.value;
      const value = await indexCoalescer.run(`${projectId}\0${key}`, async () => {
        const scan = scanSources(all.files);
        const lease = await store.acquireWorkspace(projectId);
        try {
          await lease.flush();
          return await limiter.run(async () => {
            const started = performance.now();
            const args = ["query", "--root", ".", "--font-path", "fonts"];
            if (config.fontDir) args.push("--font-path", config.fontDir);
            args.push("--diagnostic-format", "human", "-", `<${PROBE_LABEL}>`, "--field", "value", "--one");
            await mkdir(packageDir, { recursive: true });
            const run = await exec(config.typstBin, args, {
              cwd: lease.dir, timeoutMs: COMPILE_TIMEOUT_MS, input: buildProbe(entry, probeLabels(scan)),
              memory: { limitMb: rt.maxCompileMemMb, kind: "compile", projectId },
              env: childEnv({ NO_COLOR: "1", TYPST_PACKAGE_CACHE_PATH: packageDir, TYPST_PACKAGE_PATH: packageDir }),
            });
            const diagnostics = parseDiagnostics(run.stderr).slice(0, MAX_DIAGNOSTICS).map((d) => ({ ...d, message: d.message.replaceAll(`${lease.dir}/`, "") }));
            const durationMs = Math.round(performance.now() - started);
            if (run.code !== 0 || run.timedOut) {
              if (run.memoryKilled !== undefined) diagnostics.unshift({ file: null, line: 1, column: 1, severity: "error", message: `Compilation exceeded the memory limit (${rt.maxCompileMemMb} MB) and was stopped.` });
              else if (!diagnostics.some((d) => d.severity === "error")) {
                diagnostics.unshift({ file: null, line: 1, column: 1, severity: "error", message: run.timedOut ? "Compilation timed out" : run.stderr.trim().slice(0, 2000) || `typst exited with code ${run.code}` });
              }
              return { ok: false as const, result: { ok: false, diagnostics, durationMs } };
            }
            return { ok: true as const, index: assembleIndex(JSON.parse(run.stdout.toString("utf8")), scan) };
          });
        } finally {
          lease.release();
        }
      });
      if (value.ok) {
        indexCache.delete(projectId);
        indexCache.set(projectId, { key, value });
        if (indexCache.size > 100) indexCache.delete(indexCache.keys().next().value!);
      }
      return value;
    },
    async check(projectId, main, signal) {
      return (await job(projectId, await resolveMain(projectId, main), null, [], signal)).result;
    },
  };
}
