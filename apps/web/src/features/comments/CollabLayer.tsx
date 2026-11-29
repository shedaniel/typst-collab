import { lazy, Suspense, useEffect } from "react";
import type { CollabSession } from "~/features/collab/session";
import { startActivity } from "~/features/activity/store";
import { ActivityDrawer } from "~/features/activity/ActivityDrawer";
import { startAuthorRegistry } from "~/features/authorship/registry";
import { watchAuthors } from "~/features/authorship/directory";
import { useReview } from "~/features/review/store";
import { ThreadPopover } from "./ThreadPopover";
import { useCommentUi } from "./store";

const ReviewDrawer = lazy(() => import("~/features/review/ReviewDrawer"));

/** Workspace-wide pieces of the collaboration layer: live activity feed, blame registration, thread card, activity + review drawers. */
export function CollabLayer({ session }: { session: CollabSession }) {
  const reviewing = useReview((s) => s.baseline !== null);
  useEffect(() => startActivity(session.projectId), [session.projectId]);
  useEffect(() => startAuthorRegistry(session), [session]);
  useEffect(() => watchAuthors(session), [session]);
  useEffect(() => () => { useCommentUi.getState().set({ popover: null, hover: null }); useReview.getState().close(); }, [session]);
  return (
    <>
      <ThreadPopover doc={session.doc} />
      <ActivityDrawer session={session} />
      {reviewing && <Suspense fallback={null}><ReviewDrawer session={session} /></Suspense>}
    </>
  );
}
