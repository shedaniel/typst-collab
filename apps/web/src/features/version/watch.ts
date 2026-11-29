import type { CollabSession } from "~/features/collab/session";
import { HIDDEN_RECHECK_MS, POLL_MS, isChunkLoadError, shouldRecheckOnVisible } from "./decision";
import { checkVersion, reportChunkFailure, trackUnsynced } from "./store";

let started = false;

/** App-wide triggers: periodic, tab visible again, chunk/preload failures. Never reloads by itself. */
export function startVersionWatch() {
  if (started || typeof document === "undefined") return;
  started = true;
  void checkVersion("start");
  window.setInterval(() => { if (!document.hidden) void checkVersion("every 5 min"); }, POLL_MS);
  let hiddenAt: number | null = null;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { hiddenAt = Date.now(); return; }
    if (shouldRecheckOnVisible(hiddenAt, Date.now())) void checkVersion(`visible after ${Math.round(HIDDEN_RECHECK_MS / 1000)}+ s hidden`);
    hiddenAt = null;
  });
  window.addEventListener("vite:preloadError", () => reportChunkFailure("vite:preloadError"));
  window.addEventListener("unhandledrejection", (e) => { if (isChunkLoadError(e.reason)) reportChunkFailure("import()"); });
}

/** Per workspace: re-check when the Yjs socket comes back after a drop (a redeploy restarts the server). */
export function watchSession(session: CollabSession): () => void {
  let wasDown = session.connection === "disconnected";
  const onStatus = ({ status }: { status: string }) => {
    if (status === "disconnected") wasDown = true;
    else if (status === "connected" && wasDown) { wasDown = false; void checkVersion("socket reconnected"); }
  };
  session.provider.on("status", onStatus);
  const untrack = trackUnsynced(session);
  return () => { session.provider.off("status", onStatus); untrack(); };
}
