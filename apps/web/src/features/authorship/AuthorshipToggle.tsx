import { Users } from "lucide-react";
import { Tip } from "~/ui/Tooltip";
import { useAuthorship } from "./store";

/** Status bar switch for "Show authorship". */
export function AuthorshipToggle() {
  const { enabled, toggle } = useAuthorship();
  return (
    <Tip label={enabled ? "Hide authorship" : "Show authorship"} desc="Tint text by the person who wrote it" side="top">
      <button type="button" className={`sb-btn${enabled ? " is-on" : ""}`} aria-pressed={enabled} aria-label="Show authorship" onClick={toggle}>
        <Users size={13} /><span>Authors</span>
      </button>
    </Tip>
  );
}
