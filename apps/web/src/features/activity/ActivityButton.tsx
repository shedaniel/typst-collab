import { useEffect, useState } from "react";
import { Activity } from "lucide-react";
import { Tip } from "~/ui/Tooltip";
import { useIdentity } from "~/lib/identity";
import { useActivity } from "./store";
import "./activity.css";

/** Header button; a dot marks activity by others since the feed was last opened. */
export function ActivityButton() {
  const open = useActivity((s) => s.open);
  const setOpen = useActivity((s) => s.setOpen);
  const newest = useActivity((s) => s.events.find((e) => e.actor?.name !== useIdentity.getState().identity.name)?.at ?? 0);
  const [seen, setSeen] = useState(() => Date.now());
  useEffect(() => { if (open) setSeen(Date.now()); }, [open, newest]);
  const unseen = !open && newest > seen;
  return (
    <Tip label="Activity" desc={unseen ? "New activity since you last looked" : "Who changed what, live"}>
      <button type="button" className="btn btn--ghost btn--sm act-btn" aria-label={unseen ? "Activity (new)" : "Activity"} onClick={() => setOpen(true)}>
        <Activity size={15} /><span className="topbar__btn-label">Activity</span>
        {unseen && <span className="act-btn__dot" aria-hidden="true" />}
      </button>
    </Tip>
  );
}
