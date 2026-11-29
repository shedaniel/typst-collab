import { Bot } from "lucide-react";
import type { CollabSession } from "~/features/collab/session";
import { useCollaborators } from "~/features/collab/hooks";
import { Tip } from "~/ui/Tooltip";
import { relativeTime } from "~/lib/time";
import { RECENT_MS, useAgentSessions } from "./sessions";
import { useReview } from "./store";
import "./review.css";

/** Header chip while an agent edits right now or a recent agent session with changes is unreviewed. */
export function ReviewChip({ session }: { session: CollabSession }) {
  const sessions = useAgentSessions(session);
  const people = useCollaborators(session);
  const agentNow = people.find((p) => p.user.kind === "agent");
  const pending = sessions.find((s) => !s.reviewed && s.changeCount > 0 && Date.now() - (s.lastChangeAt ?? s.startedAt) < RECENT_MS);
  const target = pending ?? (agentNow ? sessions.find((s) => s.changeCount > 0) : undefined);
  if (!pending && !agentNow) return null;
  const name = agentNow?.user.name ?? pending!.actor.name;
  const count = target ? `${target.changeCount} change${target.changeCount === 1 ? "" : "s"}` : "";
  const text = agentNow ? `${name} is editing now` : `${name} made ${count}`;
  return (
    <Tip label={text} desc={target ? `${count} in ${target.files.length} file${target.files.length === 1 ? "" : "s"}, since ${relativeTime(target.startedAt)}. Review, revert or mark reviewed.` : "Changes appear live in the editor."}>
      <button type="button" className="rchip" aria-label={`${text}. Review`} disabled={!target} onClick={() => target && useReview.getState().open(target.sessionId)}>
        {agentNow ? <span className="rchip__live" aria-hidden="true" /> : <Bot size={14} aria-hidden="true" />}
        <span className="rchip__text">{text}</span>
        {target && <span className="rchip__cta">Review</span>}
      </button>
    </Tip>
  );
}
