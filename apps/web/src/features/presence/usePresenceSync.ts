import { useEffect } from "react";
import type { CollabSession } from "~/features/collab/session";
import { useIdentity } from "~/lib/identity";
import { useWorkspace } from "~/features/workspace/store";

/** Publishes our identity + current file into awareness, and re-rolls the name if someone else already uses it. */
export function usePresenceSync(session: CollabSession | null) {
  const identity = useIdentity((s) => s.identity);
  const active = useWorkspace((s) => s.active);

  useEffect(() => {
    if (!session) return;
    session.setIdentity(identity, active);
  }, [session, identity, active]);

  useEffect(() => {
    if (!session) return;
    const aw = session.awareness;
    const check = () => {
      const mine = useIdentity.getState().identity;
      const taken: string[] = [];
      let clash = false;
      aw.getStates().forEach((st, id) => {
        const name = (st as { user?: { name?: string } }).user?.name;
        if (!name || id === aw.clientID) return;
        taken.push(name);
        // the client with the larger id yields, so exactly one side re-rolls
        if (name === mine.name && id < aw.clientID) clash = true;
      });
      if (clash) useIdentity.getState().reroll("all", taken);
    };
    aw.on("change", check);
    check();
    return () => aw.off("change", check);
  }, [session]);
}
