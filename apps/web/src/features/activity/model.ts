import type { ActivityEvent, ActivityKind } from "@typst-collab/shared";

/** Insert or replace by id (aggregated edit events are re-sent with the same id), newest first. */
export function upsert(list: ActivityEvent[], incoming: ActivityEvent[]): ActivityEvent[] {
  if (!incoming.length) return list;
  const byId = new Map(list.map((e) => [e.id, e]));
  for (const e of incoming) byId.set(e.id, e);
  return [...byId.values()].sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
}

export function dayLabel(ts: number, now = Date.now()): string {
  const d = new Date(ts), n = new Date(now);
  const days = Math.round((new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime() - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return d.toLocaleDateString("en", { weekday: "long", month: "short", day: "numeric", ...(d.getFullYear() !== n.getFullYear() ? { year: "numeric" } : {}) });
}

export function groupByDay(list: ActivityEvent[], now = Date.now()): { day: string; events: ActivityEvent[] }[] {
  const out: { day: string; events: ActivityEvent[] }[] = [];
  for (const e of list) {
    const day = dayLabel(e.at, now);
    const last = out[out.length - 1];
    if (last && last.day === day) last.events.push(e); else out.push({ day, events: [e] });
  }
  return out;
}

export const isAgentEvent = (e: ActivityEvent) => e.actor?.kind === "agent" || e.kind === "agent-session";

export type ActorFilter = "everyone" | "people" | "agents";
export type KindGroup = "edits" | "files" | "comments" | "versions";
export const KIND_GROUP: Record<ActivityKind, KindGroup> = {
  edit: "edits", create: "files", delete: "files", rename: "files", upload: "files", import: "files",
  comment: "comments", version: "versions", restore: "versions", "agent-session": "versions", "agent-change": "edits", authors: "edits",
};

export function filterEvents(list: ActivityEvent[], actor: ActorFilter, kinds: Set<KindGroup>): ActivityEvent[] {
  return list.filter((e) => {
    if (actor === "people" && isAgentEvent(e)) return false;
    if (actor === "agents" && !isAgentEvent(e)) return false;
    return kinds.size === 0 || kinds.has(KIND_GROUP[e.kind]);
  });
}

/** "+120 −8 chars" → "+120 −8". */
const editStat = (detail?: string) => detail?.replace(/\s*chars?$/, "").trim();

/** One readable sentence, split so the UI can emphasise the subject (actor) and object (path). */
export function describe(e: ActivityEvent): { verb: string; object?: string; extra?: string } {
  const path = e.path;
  switch (e.kind) {
    case "edit": return { verb: "edited", object: path, extra: editStat(e.detail) };
    case "create": return path ? { verb: "created", object: path } : { verb: e.detail ?? "created the project" };
    case "delete": return { verb: e.detail?.includes("folder") ? "deleted the folder" : "deleted", object: path };
    case "rename": {
      const m = e.detail?.match(/^(renamed|moved)(?: folder)? (.+) → (.+)$/);
      return m ? { verb: m[1]!, object: m[2]!, extra: `→ ${m[3]!}` } : { verb: "renamed", object: path, extra: e.detail };
    }
    case "upload": return { verb: e.detail?.startsWith("replaced") ? "replaced" : "uploaded", object: path, extra: e.detail?.match(/\(([^)]+)\)$/)?.[1] };
    case "import": return { verb: "imported files", extra: e.detail };
    case "version": return { verb: e.detail ?? "saved a version" };
    case "restore": return { verb: e.detail ?? "restored a version" };
    case "agent-session": return { verb: "started an agent session", extra: "a snapshot was saved before the changes" };
    case "comment": {
      const d = e.detail ?? "commented";
      const q = d.match(/^([^:]+):\s*(.+)$/);
      return q ? { verb: `${q[1]!} on`, object: path, extra: q[2]! } : { verb: `${d}${path ? " on" : ""}`, object: path };
    }
    default: return { verb: e.kind, object: path, extra: e.detail };
  }
}
