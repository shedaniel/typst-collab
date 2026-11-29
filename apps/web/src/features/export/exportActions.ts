import { exportUrl, ApiError } from "~/lib/api";
import { downloadBlob, downloadUrl } from "~/lib/download";
import { toast } from "~/lib/toasts";
import { previewHandle, usePreview } from "~/features/preview/store";
import { identityHeaders } from "~/lib/identity";

const safeName = (n: string) => n.replace(/[\\/:*?"<>|]+/g, "-").trim() || "document";

/** Fetches the server-compiled PDF so compile errors surface as a message instead of a broken download. */
export async function exportPdf(projectId: string, name: string): Promise<void> {
  const id = toast.info("Compiling PDF…");
  try {
    const res = await fetch(exportUrl(projectId, "pdf"), { headers: identityHeaders() });
    if (!res.ok) {
      let message = `The server answered ${res.status}.`;
      try { const body = await res.json() as { error?: { message?: string } }; if (body.error?.message) message = body.error.message; } catch { /* not JSON */ }
      throw new ApiError(res.status, "export_failed", message);
    }
    downloadBlob(await res.blob(), `${safeName(name)}.pdf`);
    toast.success("PDF ready", `${safeName(name)}.pdf`);
  } catch (e) {
    toast.error("Couldn’t export the PDF", e instanceof Error ? e.message : String(e));
  } finally {
    void id;
  }
}

export function exportZip(projectId: string) {
  downloadUrl(exportUrl(projectId, "zip"));
}

export async function exportPng(name: string): Promise<void> {
  const page = usePreview.getState().page;
  const blob = await previewHandle.renderPng?.(page);
  if (!blob) { toast.error("Nothing to export yet", "The preview has no rendered page."); return; }
  downloadBlob(blob, `${safeName(name)}-page-${page}.png`);
}
