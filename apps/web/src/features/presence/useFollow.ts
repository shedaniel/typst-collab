import { useEffect } from "react";
import * as Y from "yjs";
import { getFiles } from "@typst-collab/shared";
import type { CollabSession } from "~/features/collab/session";
import { toast } from "~/lib/toasts";
import { useWorkspace } from "~/features/workspace/store";

/** While following a collaborator, mirror their file and cursor into our editor (without taking focus). */
export function useFollow(session: CollabSession) {
  const following = useWorkspace((s) => s.following);

  useEffect(() => {
    if (following == null) return;
    const aw = session.awareness;
    let last = "";
    let timer = 0;
    const sync = () => {
      const st = aw.getStates().get(following) as { user?: { name: string }; file?: string | null; cursor?: { head?: unknown } } | undefined;
      if (!st) { toast.info("They left the project", "You stopped following."); useWorkspace.getState().follow(null); return; }
      const path = st.file;
      if (!path) return;
      let line = 1, column = 1;
      const ytext = getFiles(session.doc).get(path);
      if (ytext && st.cursor?.head) {
        const abs = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(st.cursor.head), session.doc);
        if (abs) {
          const before = ytext.toString().slice(0, abs.index).split("\n");
          line = before.length; column = before[before.length - 1]!.length + 1;
        }
      }
      const key = `${path}:${line}:${column}`;
      if (key === last) return;
      last = key;
      useWorkspace.getState().goto({ path, line, column, silent: true });
    };
    const onChange = () => { window.clearTimeout(timer); timer = window.setTimeout(sync, 120); };
    aw.on("change", onChange);
    sync();
    return () => { aw.off("change", onChange); window.clearTimeout(timer); };
  }, [session, following]);
}
