import { refreshAuthorAliases } from "~/features/authorship/aliases";
import { checkAuthResponse } from "~/lib/api";
import { endGuestSession } from "~/lib/auth";
import { useAccess } from "~/features/auth/access";
import { create } from "zustand";
import type { ActivityEvent } from "@typst-collab/shared";
import { upsert } from "./model";

const PAGE = 50;

interface ActivityState {
  projectId: string | null;
  events: ActivityEvent[];
  loading: boolean;
  loadingOlder: boolean;
  error: string | null;
  hasMore: boolean;
  live: "connecting" | "live" | "offline";
  open: boolean;
  /** Bumped on every agent-change / agent-session event (agent-change is SSE-only and kept out of the feed). */
  agentPulse: number;
  setOpen(open: boolean): void;
  loadOlder(): Promise<void>;
  retry(): void;
}

async function fetchPage(projectId: string, before?: number): Promise<ActivityEvent[]> {
  const q = new URLSearchParams({ limit: String(PAGE) });
  if (before !== undefined) q.set("before", String(before));
  const res = await fetch(`/api/projects/${projectId}/activity?${q}`);
  if (!res.ok) { await checkAuthResponse(res); throw new Error(`The server answered ${res.status}`); }
  return (await res.json()) as ActivityEvent[];
}

let restart: (() => void) | null = null;

export const useActivity = create<ActivityState>((set, get) => ({
  projectId: null, events: [], loading: false, loadingOlder: false, error: null, hasMore: false, live: "connecting", open: false, agentPulse: 0,
  setOpen: (open) => set({ open }),
  async loadOlder() {
    const { projectId, events, loadingOlder } = get();
    const oldest = events[events.length - 1];
    if (!projectId || !oldest || loadingOlder) return;
    set({ loadingOlder: true });
    try {
      const page = await fetchPage(projectId, oldest.at);
      if (get().projectId === projectId) set((s) => ({ events: upsert(s.events, page), hasMore: page.length === PAGE }));
    } catch (e) { set({ error: e instanceof Error ? e.message : String(e) }); }
    finally { set({ loadingOlder: false }); }
  },
  retry: () => restart?.(),
}));

/**
 * Keeps the feed of one project live for the workspace's lifetime: first page over REST, then SSE (`activity` events upserted by id).
 * Reconnects with exponential backoff and refetches the newest page after every reconnect so nothing is missed.
 */
export function startActivity(projectId: string): () => void {
  useActivity.setState({ projectId, events: [], loading: true, error: null, hasMore: false, live: "connecting" });
  let es: EventSource | null = null;
  let timer = 0;
  let delay = 1000;
  let stopped = false;

  const refresh = async () => {
    try {
      const page = await fetchPage(projectId);
      if (stopped) return;
      useActivity.setState((s) => ({ events: upsert(s.events, page), hasMore: s.events.length ? s.hasMore : page.length === PAGE, error: null }));
    } catch (e) {
      if (!stopped) useActivity.setState({ error: e instanceof Error ? e.message : String(e) });
    } finally { if (!stopped) useActivity.setState({ loading: false }); }
  };

  const connect = () => {
    if (stopped) return;
    es?.close();
    useActivity.setState({ live: "connecting" });
    es = new EventSource(`/api/projects/${projectId}/activity/stream`);
    es.addEventListener("authors", () => { void refreshAuthorAliases(projectId); });
    es.addEventListener("ready", () => { delay = 1000; useActivity.setState({ live: "live" }); void refresh(); });
    es.addEventListener("activity", (ev) => {
      try {
        const e = JSON.parse((ev as MessageEvent<string>).data) as ActivityEvent;
        if ((e.kind as string) === "authors") { void refreshAuthorAliases(projectId); return; }
        if (e.kind === "agent-change") { useActivity.setState((s) => ({ agentPulse: s.agentPulse + 1 })); return; }
        useActivity.setState((s) => ({ events: upsert(s.events, [e]), agentPulse: e.kind === "agent-session" ? s.agentPulse + 1 : s.agentPulse }));
      }
      catch { /* malformed frame */ }
    });
    // accounts mode: the session or the access to this project ended (the same reasons the sockets close with)
    es.addEventListener("session-ended", (ev) => {
      let reason = "";
      try { reason = (JSON.parse((ev as MessageEvent<string>).data) as { reason?: string }).reason ?? ""; } catch { /* no reason */ }
      stopped = true; es?.close();
      useAccess.setState({ lost: reason === "access-lost" ? 4404 : 4401 });
      endGuestSession(reason);
    });
    es.onerror = () => {
      useActivity.setState({ live: "offline" });
      // EventSource retries on its own unless the response was fatal (closed); then back off ourselves
      if (es?.readyState === EventSource.CLOSED) { window.clearTimeout(timer); timer = window.setTimeout(connect, delay); delay = Math.min(delay * 2, 30_000); }
    };
  };

  restart = () => { delay = 1000; useActivity.setState({ loading: true, error: null }); void refresh(); connect(); };
  void refresh();
  connect();
  return () => {
    stopped = true;
    window.clearTimeout(timer);
    es?.close();
    restart = null;
    useActivity.setState({ projectId: null, events: [], live: "connecting", open: false });
  };
}
