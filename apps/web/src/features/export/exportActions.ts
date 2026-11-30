import { checkAuthResponse } from "~/lib/api";
import type { Diagnostic } from "@typst-collab/shared";
import { exportUrl, ApiError, reportLimit } from "~/lib/api";
import { isQuotaCode, isRateCode, limitMessage } from "~/lib/limits";
import { downloadBlob, downloadUrl } from "~/lib/download";
import { toast } from "~/lib/toasts";
import { previewHandle, usePreview } from "~/features/preview/store";
import { identityHeaders } from "~/lib/identity";

/** A file name the OS accepts: no path separators, reserved or control characters, no leading dots, bounded length. */
export function safeName(name: string): string {
  const s = name.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, "-").replace(/\s+/g, " ").replace(/^[\s.-]+|[\s.-]+$/g, "").slice(0, 100).trim();
  return s || "document";
}

/** `<project>[-<suffix>].<ext>` */
export const exportFileName = (project: string, ext: string, suffix?: string) => `${safeName(project)}${suffix ? `-${suffix}` : ""}.${ext}`;

/** Human message for a failed export: the server's `{error:{message}}`, or the first compile error of a 422. */
export async function exportError(res: Response): Promise<ApiError> {
  let message = `The server answered ${res.status}.`;
  let code = "export_failed"; let details: unknown;
  try {
    const body = (await res.json()) as { error?: { message?: string; code?: string; details?: unknown }; diagnostics?: Diagnostic[] };
    const firstErr = body.diagnostics?.find((d) => d.severity === "error");
    if (body.error?.message) { message = body.error.message; if (body.error.code && (isQuotaCode(body.error.code) || isRateCode(body.error.code))) { code = body.error.code; details = body.error.details; } }
    else if (firstErr) message = `${firstErr.file ? `${firstErr.file}:${firstErr.line}: ` : ""}${firstErr.message}`;
  } catch { /* not JSON */ }
  const retry = Number(res.headers.get("retry-after"));
  if (retry > 0) details = { ...(details && typeof details === "object" ? details : {}), retryAfterSec: retry };
  const err = new ApiError(res.status, code, limitMessage(code, details) ?? message, details);
  reportLimit(err);
  return err;
}

/** GET/POST an export and return its bytes; throws ApiError with the server's message, or an AbortError. */
export async function fetchExport(url: string, signal?: AbortSignal, init: RequestInit = {}): Promise<Blob> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal, headers: { ...identityHeaders(), ...(init.headers as Record<string, string> | undefined) } });
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    throw new ApiError(0, "network", "Cannot reach the server. Check your connection and try again.");
  }
  if (!res.ok) { await checkAuthResponse(res); throw await exportError(res); }
  return res.blob();
}

/** One-click PDF with Typst's defaults; compile errors surface as a message instead of a broken download. */
export async function exportPdf(projectId: string, name: string): Promise<void> {
  toast.info("Compiling PDF…");
  try {
    const file = exportFileName(name, "pdf");
    downloadBlob(await fetchExport(exportUrl(projectId, "pdf")), file);
    toast.success("PDF ready", file);
  } catch (e) {
    toast.error("Couldn’t export the PDF", e instanceof Error ? e.message : String(e));
  }
}

export function exportZip(projectId: string) {
  downloadUrl(exportUrl(projectId, "zip"));
}

/** The current preview page as PNG, rendered in the browser (instant, matches the preview). */
export async function exportPng(name: string): Promise<void> {
  const page = usePreview.getState().page;
  const blob = await previewHandle.renderPng?.(page);
  if (!blob) { toast.error("Nothing to export yet", "The preview has no rendered page."); return; }
  downloadBlob(blob, exportFileName(name, "png", `page-${page}`));
}

/** Rough PNG size: pixels of an A4-ish page at `ppi` × a typical compression ratio for documents (very approximate). */
export function estimatePngBytes(pages: number, ppi: number): { low: number; high: number } {
  const px = 8.27 * ppi * 11.69 * ppi;
  return { low: pages * px * 0.06, high: pages * px * 0.35 };
}
