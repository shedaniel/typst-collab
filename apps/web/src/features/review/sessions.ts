import { useEffect, useMemo, useState } from "react";
import { getMeta, getReviewedSessions, type ClientIdentity, type VersionSummary } from "@typst-collab/shared";
import type { CollabSession } from "~/features/collab/session";
import { useActivity } from "~/features/activity/store";

export interface AgentSession { baseline: string; agent: ClientIdentity | null; agentName: string; at: number; reviewed: boolean }

/** Sessions older than this no longer raise the header chip (they stay reviewable from Activity / Versions). */
export const RECENT_MS = 3 * 86_400_000;

const nameOf = (v: Pick<VersionSummary, "author" | "label">) => v.author?.name ?? v.label?.replace(/^Before /, "") ?? "An agent";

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

export function markReviewed(session: CollabSession, baseline: string, reviewed = true) {
  const cur = getReviewedSessions(session.doc);
  const next = reviewed ? [...new Set([...cur, baseline])].slice(-200) : cur.filter((x) => x !== baseline);
  session.doc.transact(() => getMeta(session.doc).set("reviewedSessions", next), "review");
}

/** Agent sessions of the project, newest first: `versions?kind=agent`, refreshed whenever the feed reports a new session. */
export function useAgentSessions(session: CollabSession): AgentSession[] {
  const reviewed = useReviewedSessions(session);
  const live = useActivity((s) => s.events.filter((e) => e.kind === "agent-session" && e.versionId).map((e) => `${e.versionId}`).join());
  const events = useActivity((s) => s.events);
  const [versions, setVersions] = useState<VersionSummary[]>([]);
  useEffect(() => {
    let alive = true;
    fetch(`/api/projects/${session.projectId}/versions?kind=agent`)
      .then((r) => (r.ok ? (r.json() as Promise<VersionSummary[]>) : []))
      .then((v) => { if (alive) setVersions(v.filter((x) => x.kind === "agent")); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [session.projectId, live]);

  return useMemo(() => {
    const byId = new Map<string, AgentSession>();
    for (const v of versions) byId.set(v.id, { baseline: v.id, agent: v.author ?? null, agentName: nameOf(v), at: v.createdAt, reviewed: false });
    for (const e of events) {
      if (e.kind !== "agent-session" || !e.versionId || byId.has(e.versionId)) continue;
      byId.set(e.versionId, { baseline: e.versionId, agent: e.actor, agentName: e.actor?.name ?? "An agent", at: e.at, reviewed: false });
    }
    const set = new Set(reviewed);
    return [...byId.values()].map((s) => ({ ...s, reviewed: set.has(s.baseline) })).sort((a, b) => b.at - a.at);
  }, [versions, events, reviewed]);
}
