import { Download, FileArchive, FileImage, FileText } from "lucide-react";
import { Menu, useMenu } from "~/ui/Menu";
import { exportPdf, exportPng, exportZip } from "./exportActions";
import { usePreview } from "~/features/preview/store";

export function ExportMenu({ projectId, projectName }: { projectId: string; projectName: string }) {
  const m = useMenu();
  const page = usePreview((s) => s.page);
  const hasDoc = usePreview((s) => s.hasDocument);
  return (
    <>
      <button ref={m.ref} type="button" className="btn btn--sm topbar__export" aria-haspopup="menu" aria-expanded={m.open} onClick={m.toggle}>
        <Download size={14} /> Export
      </button>
      <Menu
        open={m.open} onClose={m.close} anchor={m.ref} placement="bottom-end" label="Export"
        items={[
          { id: "pdf", label: "PDF", hint: "Compiled on the server", icon: <FileText size={14} />, onSelect: () => void exportPdf(projectId, projectName) },
          { id: "png", label: `PNG of page ${page}`, hint: "High-resolution image", icon: <FileImage size={14} />, disabled: !hasDoc, onSelect: () => void exportPng(projectName) },
          { separator: true },
          { id: "zip", label: "Project ZIP", hint: "Sources, images and fonts", icon: <FileArchive size={14} />, onSelect: () => exportZip(projectId) },
        ]}
      />
    </>
  );
}
