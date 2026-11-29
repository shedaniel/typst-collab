import { create } from "zustand";
import type { CollabSession } from "~/features/collab/session";
import { currentSession } from "~/features/collab/current";
import { FLUSH_CAP_MS, SNOOZE_MS, updateAvailable } from "./decision";

const SNOOZE_KEY = "typst-collab:update-snoozed-until";

const readSnooze = (): number => { try { return Number(sessionStorage.getItem(SNOOZE_KEY)) || 0; } catch { return 0; } };
const writeSnooze = (t: number) => { try { sessionStorage.setItem(SNOOZE_KEY, String(t)); } catch { /* private mode */ } };

interface VersionState {
  /** `build` last reported by the server (null: unknown). */
  server: string | null;
  snoozedUntil: number;
  chunkFailure: boolean;
  visible: boolean;
  /** "saving": waiting for the socket to drain; "unsynced": offline edits that a reload could lose. */
  reload: "idle" | "saving" | "unsynced";
}

export const useVersion = create<VersionState>(() => ({ server: null, snoozedUntil: readSnooze(), chunkFailure: false, visible: false, reload: "idle" }));

const current = () => (typeof __BUILD_ID__ === "string" ? __BUILD_ID__ : "dev");
let snoozeTimer = 0;

function recompute() {
  const s = useVersion.getState();
  const now = Date.now();
  const visible = updateAvailable({ current: current(), server: s.server, now, snoozedUntil: s.snoozedUntil, chunkFailure: s.chunkFailure });
  if (visible !== s.visible) useVersion.setState({ visible });
  window.clearTimeout(snoozeTimer);
  if (!visible && s.snoozedUntil > now && s.server && s.server !== current()) snoozeTimer = window.setTimeout(recompute, s.snoozedUntil - now + 50);
}

/** Asks the server which build it serves. Quiet on any failure. */
export async function checkVersion(reason: string): Promise<void> {
  if (current() === "dev") return;
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 6000);
    const res = await fetch("/api/health", { cache: "no-store", signal: ctl.signal }).finally(() => clearTimeout(t));
    if (!res.ok) return;
    const body = (await res.json()) as { build?: string | null };
    useVersion.setState({ server: typeof body.build === "string" && body.build ? body.build : null });
    console.debug(`[version] check (${reason}): running ${current()}, server ${body.build ?? "unknown"}`);
    recompute();
  } catch { /* offline or restarting: try again later */ }
}

/** A lazily loaded chunk or preload failed: the running JS is probably stale. Overrides "Later". */
export function reportChunkFailure(where: string) {
  if (current() === "dev") return;
  console.debug(`[version] chunk load failure (${where})`);
  useVersion.setState({ chunkFailure: true });
  void checkVersion("chunk failure");
}

export function snoozeUpdate() {
  const until = Date.now() + SNOOZE_MS;
  writeSnooze(until);
  useVersion.setState({ snoozedUntil: until, chunkFailure: false, reload: "idle" });
  recompute();
}

/** Local edits made while the socket was down that the server has not seen. */
const unsynced = new WeakMap<CollabSession, boolean>();

export function trackUnsynced(session: CollabSession): () => void {
  const onUpdate = (_u: Uint8Array, origin: unknown) => { if (origin !== session.provider && session.connection !== "connected") unsynced.set(session, true); };
  const onSync = (synced: boolean) => { if (synced) unsynced.set(session, false); };
  session.doc.on("update", onUpdate);
  session.provider.on("sync", onSync);
  return () => { session.doc.off("update", onUpdate); session.provider.off("sync", onSync); };
}

/** Waits (at most `capMs`) for what has been sent to leave the socket; reports edits that cannot be sent. */
export async function flushSession(session: CollabSession | null, capMs = FLUSH_CAP_MS): Promise<{ unsynced: boolean }> {
  if (!session) return { unsynced: false };
  const t0 = Date.now();
  while (Date.now() - t0 < capMs) {
    const ws = session.provider.ws;
    if (session.connection === "connected" && (!ws || ws.bufferedAmount === 0)) { await new Promise((r) => setTimeout(r, 120)); return { unsynced: false }; }
    if (session.connection !== "connected") break;
    await new Promise((r) => setTimeout(r, 50));
  }
  return { unsynced: session.connection !== "connected" && unsynced.get(session) === true };
}

/** Reloads once pending edits are flushed; with edits that cannot be sent it asks first (`force` skips the question). */
export async function reloadApp(force = false): Promise<void> {
  useVersion.setState({ reload: "saving" });
  if (!force) {
    const r = await flushSession(currentSession.get());
    if (r.unsynced) { useVersion.setState({ reload: "unsynced" }); return; }
  }
  location.reload();
}

export const dismissUnsyncedWarning = () => useVersion.setState({ reload: "idle" });
