import { checkAuthResponse } from "~/lib/api";
import { useEffect, useState } from "react";
import { getMeta, getReviewedSessions, type AgentChange, type AgentSessionSummary } from "@typst-collab/shared";
import type { CollabSession } from "~/features/collab/session";
import { useActivity } from "~/features/activity/store";

/** Sessions older than this no longer raise the header chip (they stay reviewable from Activity). */
export const RECENT_MS = 3 * 86_400_000;

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url);
  if (!r.ok) { await checkAuthResponse(r); throw new Error(`The server answered ${r.status}`); }
  return (await r.json()) as T;
}

export function useReviewedSessions(session: CollabSession): string[] {
  const [list, setList] = useState(() => getReviewedSessions(session.doc));
  useEffect(() => {
    const meta = getMeta(session.doc);
    const read = () => setList(getReviewedSessions(session.doc));
    meta.observe(read);
    read();
    return () => meta.unobserve(read);
  }, [session]);
  return list;
}

/** `meta.reviewedSessions` holds baseline version ids (== session ids). */
export function markReviewed(session: CollabSession, baseline: string, reviewed = true) {
  const cur = getReviewedSessions(session.doc);
  const next = reviewed ? [...new Set([...cur, baseline])].slice(-200) : cur.filter((x) => x !== baseline);
  session.doc.transact(() => getMeta(session.doc).set("reviewedSessions", next), "review");
}

/** Bumps whenever the feed reports agent work (new session or a recorded agent change). */
const useAgentPulse = () => useActivity((s) => s.agentPulse);

/** The project's agent sessions (newest first) with their reviewed flag; refreshed on agent activity. */
export function useAgentSessions(session: CollabSession): (AgentSessionSummary & { reviewed: boolean })[] {
  const reviewed = useReviewedSessions(session);
  const pulse = useAgentPulse();
  const [list, setList] = useState<AgentSessionSummary[]>([]);
  useEffect(() => {
    let alive = true;
    const t = window.setTimeout(() => {
      getJson<AgentSessionSummary[]>(`/api/projects/${session.projectId}/agent-sessions`).then((v) => { if (alive) setList(v); }).catch(() => undefined);
    }, pulse ? 600 : 0);
    return () => { alive = false; window.clearTimeout(t); };
  }, [session.projectId, pulse]);
  const set = new Set(reviewed);
  return list.map((s) => ({ ...s, reviewed: set.has(s.baselineVersionId) }));
}

/** The agent's change log for one session, kept current with `?after=` on every agent pulse. */
export function useAgentChanges(projectId: string, sessionId: string | null) {
  const pulse = useAgentPulse();
  const [state, setState] = useState<{ sessionId: string | null; changes: AgentChange[]; loading: boolean; error: string | null }>({ sessionId: null, changes: [], loading: true, error: null });
  useEffect(() => {
    if (!sessionId) return;
    let alive = true;
    const fresh = state.sessionId !== sessionId;
    const after = fresh ? undefined : state.changes[state.changes.length - 1]?.id;
    if (fresh) setState({ sessionId, changes: [], loading: true, error: null });
    getJson<AgentChange[]>(`/api/projects/${projectId}/agent-sessions/${encodeURIComponent(sessionId)}/changes${after !== undefined ? `?after=${after}` : ""}`)
      .then((more) => {
        if (!alive) return;
        setState((s) => {
          const base = s.sessionId === sessionId ? s.changes : [];
          const seen = new Set(base.map((c) => c.id));
          return { sessionId, changes: [...base, ...more.filter((c) => !seen.has(c.id))].sort((a, b) => a.id - b.id), loading: false, error: null };
        });
      })
      .catch((e: unknown) => { if (alive) setState((s) => ({ ...s, loading: false, error: e instanceof Error ? e.message : String(e) })); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, sessionId, pulse]);
  return state.sessionId === sessionId ? state : { sessionId, changes: [], loading: true, error: null };
}
