import { useMemo } from "react";
import { Users } from "lucide-react";
import { getAuthors } from "@typst-collab/shared";
import { Tip } from "~/ui/Tooltip";
import { useSession } from "~/features/collab/hooks";
import { authorId } from "~/lib/identity";
import { currentByAuthorId, authorIdOf, agentLabel } from "./attribution";
import { useAuthorDirectory } from "./directory";
import { useAuthorship, useCanSeeAuthorship } from "./store";

/** Everyone who has written in this project, current colours; follows the `authors` map live. */
function useAuthorList() {
  const session = useSession();
  const version = useAuthorDirectory((s) => s.version);
  return useMemo(() => {
    void version;
    return [...currentByAuthorId(getAuthors(session.doc).entries()).entries()].map(([id, info]) => ({ id, info }));
  }, [session, version]);
}

/** Status bar switch for "Show authorship": coloured dots for the authors, and who they are on hover. */
export function AuthorshipToggle() {
  const { enabled, toggle } = useAuthorship();
  const allowed = useCanSeeAuthorship();
  const authors = useAuthorList();
  const me = authorId();
  if (!allowed) return null; // read-only roles do not see who wrote what
  const desc = authors.length
    ? authors.map(({ id, info }) => (info.kind === "agent" ? agentLabel(info.name, info.ownerName) : `${info.name}${id === me ? " (you)" : ""}`)).join("\n")
    : "Tint text by the person who wrote it";
  return (
    <Tip label={enabled ? "Hide authorship" : "Show authorship"} desc={desc} side="top">
      <button type="button" className={`sb-btn${enabled ? " is-on" : ""}`} aria-pressed={enabled} aria-label="Authors: show authorship" onClick={toggle}>
        <Users size={13} /><span>Authors</span>
        {authors.length > 0 && (
          <span className="sb-authors" aria-hidden="true">
            {authors.slice(0, 4).map(({ id, info }) => <i key={id} data-author={authorIdOf(info)} className={`sb-authors__dot${info.kind === "agent" ? " is-agent" : ""}`} style={{ background: info.color }} />)}
          </span>
        )}
      </button>
    </Tip>
  );
}
