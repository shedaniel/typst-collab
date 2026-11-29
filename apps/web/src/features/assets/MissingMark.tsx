import { AlertTriangle } from "lucide-react";
import { Tip } from "~/ui/Tooltip";
import { useIsMissing } from "./missing";

/** Warning glyph shown next to an asset whose content is gone from storage. */
export function MissingMark({ path }: { path: string }) {
  const missing = useIsMissing(path);
  if (!missing) return null;
  return (
    <Tip label="Content missing from storage" desc="Re-upload to restore it." side="right">
      <AlertTriangle size={13} className="trow__missing" aria-label="Content missing from storage" />
    </Tip>
  );
}
