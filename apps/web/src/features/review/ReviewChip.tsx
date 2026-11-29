import { Bot } from "lucide-react";
import type { CollabSession } from "~/features/collab/session";
import { useCollaborators } from "~/features/collab/hooks";
import { Tip } from "~/ui/Tooltip";
import { relativeTime } from "~/lib/time";
import { RECENT_MS, useAgentSessions } from "./sessions";
import { useReview } from "./store";
import "./review.css";

/** Header chip while an agent edits right now or a recent agent session is unreviewed. */
export function ReviewChip({ session }: { session: CollabSession }) {
  const sessions = useAgentSessions(session);
  const people = useCollaborators(session);
  const agentNow = people.find((p) => p.user.kind === "agent");
  const pending = sessions.find((s) => !s.reviewed && Date.now() - s.at < RECENT_MS);
  const target = pending ?? (agentNow ? sessions[0] : undefined);
  if (!pending && !agentNow) return null;
  const name = agentNow?.user.name ?? pending!.agentName;
  const text = agentNow ? `${name} is editing now` : `${name} made changes`;
  return (
    <Tip label={text} desc={target ? `Session started ${relativeTime(target.at)}. Review, revert or mark it reviewed.` : "Changes appear live in the editor."}>
      <button type="button" className="rchip" aria-label={`${text}. Review`} disabled={!target} onClick={() => target && useReview.getState().open(target.baseline)}>
        {agentNow ? <span className="rchip__live" aria-hidden="true" /> : <Bot size={14} aria-hidden="true" />}
        <span className="rchip__text">{text}</span>
        {target && <span className="rchip__cta">Review</span>}
      </button>
    </Tip>
  );
}
