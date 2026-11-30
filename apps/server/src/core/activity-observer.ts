import * as Y from "yjs";
import { getFiles, getThreads, readThread, type ClientIdentity, type SuggestionPayload, type ThreadMessage } from "@typst-collab/shared";
import type { ActivityLog } from "./activity";
import type { DocManager, LoadedDoc } from "./docs";

/** `tr.meta` flag: a transaction that nets out to nothing (a refused write applied and reverted at once) leaves no trace in the activity feed. */
export const NO_ACTIVITY = "typst-collab:no-activity";

const clip = (s: string, n = 120) => {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
};

/**
 * Derive activity events from Y.Doc changes:
 *  - text edits (any origin except load/restore) are counted and aggregated per actor+file,
 *  - file create/delete/rename made directly by websocket peers (server-side writes record richer events themselves),
 *  - comment threads: created / replied / resolved / reopened / suggestion accepted or rejected.
 * Actor = server-side actor for string origins, else the awareness identity of the websocket peer (null if unknown).
 */
export function observeActivity(l: LoadedDoc, docs: DocManager, activity: ActivityLog, muted: (projectId: string) => boolean) {
  const skip = (origin: unknown, tr?: Y.Transaction) => origin === "load" || origin === "restore" || muted(l.id) || tr?.meta.get(NO_ACTIVITY) === true;

  const files = getFiles(l.doc);
  files.observeDeep((events, tr) => {
    if (skip(tr.origin, tr)) return;
    const actor = docs.actorOf(l, tr.origin);
    const now = Date.now();
    const counts = new Map<string, { added: number; removed: number }>();
    const created: string[] = [];
    const deleted: string[] = [];
    for (const ev of events) {
      if (ev.target === files) {
        if (typeof tr.origin === "string") continue; // server writes record create/delete/rename explicitly
        for (const [path, ch] of ev.changes.keys) {
          if (ch.action === "add") created.push(path);
          else if (ch.action === "delete") deleted.push(path);
        }
      } else if (ev.target instanceof Y.Text && typeof ev.path[0] === "string") {
        const path = ev.path[0];
        const c = counts.get(path) ?? { added: 0, removed: 0 };
        if (events.length === 1 && tr.changed.size === 1 && tr.changed.has(ev.target as Y.AbstractType<any>)) {
          // The common case (one keystroke / paste in one file, nothing else touched): count from the transaction itself, O(clients).
          // `YTextEvent.delta` walks EVERY item of the text, so on a long-lived doc each keystroke cost O(items): 0.1 ms -> 1.75 ms after
          // 40k edits. (`tr.changed` guards against counting items of other types, e.g. a comment thread edited in the same transaction.)
          for (const [client, clock] of tr.afterState) c.added += clock - (tr.beforeState.get(client) ?? 0);
          for (const items of tr.deleteSet.clients.values()) for (const d of items) c.removed += d.len;
          counts.set(path, c);
          continue;
        }
        for (const d of (ev as Y.YTextEvent).delta) {
          if (typeof d.insert === "string") c.added += d.insert.length;
          else if (d.insert !== undefined) c.added += 1;
          if (d.delete) c.removed += d.delete;
        }
        counts.set(path, c);
      }
    }
    for (const [path, c] of counts) activity.noteEdit(l.id, actor, path, c.added, c.removed, now);
    if (created.length === 1 && deleted.length === 1) {
      activity.record({ projectId: l.id, kind: "rename", actor, path: created[0], detail: `renamed ${deleted[0]} → ${created[0]}`, at: now });
    } else {
      for (const path of created) activity.record({ projectId: l.id, kind: "create", actor, path, at: now });
      for (const path of deleted) activity.record({ projectId: l.id, kind: "delete", actor, path, at: now });
    }
  });

  const threads = getThreads(l.doc);
  threads.observeDeep((events, tr) => {
    if (skip(tr.origin, tr)) return;
    const origActor = docs.actorOf(l, tr.origin);
    const now = Date.now();
    const out: { threadId: string; detail: string; actor: ClientIdentity | null }[] = [];
    const created = new Set<string>();
    for (const ev of events) {
      try {
        if (ev.target === threads) {
          for (const [id, ch] of ev.changes.keys) {
            if (ch.action !== "add") continue;
            const m = threads.get(id);
            if (!(m instanceof Y.Map)) continue;
            created.add(id);
            const t = readThread(id, m);
            const first = t.messages[0]?.text;
            const what = t.kind === "suggestion" ? "suggested a change" : t.kind === "pin" ? "added a pin" : "commented";
            out.push({ threadId: id, detail: first ? `${what}: “${clip(first)}”` : what, actor: t.author ?? origActor });
          }
        } else if (ev.path.length === 1 && ev.target instanceof Y.Map) {
          const id = ev.path[0] as string;
          if (created.has(id)) continue;
          const m = ev.target as Y.Map<unknown>;
          const keys = (ev as Y.YMapEvent<unknown>).keysChanged;
          const by = origActor ?? (m.get("resolvedBy") as ClientIdentity | undefined) ?? null;
          if (keys.has("suggestion")) {
            const s = m.get("suggestion") as SuggestionPayload | undefined;
            if (s?.status === "accepted") { out.push({ threadId: id, detail: "accepted a suggestion", actor: by }); continue; }
            if (s?.status === "rejected") { out.push({ threadId: id, detail: "rejected a suggestion", actor: by }); continue; }
          }
          if (keys.has("resolved")) {
            out.push({ threadId: id, detail: m.get("resolved") ? "resolved a comment" : "reopened a comment", actor: by });
          }
        } else if (ev.path.length === 2 && ev.path[1] === "messages" && ev.target instanceof Y.Array) {
          const id = ev.path[0] as string;
          if (created.has(id)) continue;
          for (const item of ev.changes.added) {
            for (const msg of item.content.getContent() as ThreadMessage[]) {
              if (msg?.text && !msg.editedAt) out.push({ threadId: id, detail: `replied: “${clip(msg.text)}”`, actor: msg.author ?? origActor });
            }
          }
        }
      } catch {
        // malformed thread data from a peer: ignore for the feed
      }
    }
    for (const o of out) {
      const m = threads.get(o.threadId);
      const anchor = m instanceof Y.Map ? (m.get("anchor") as { file?: string } | undefined) : undefined;
      activity.record({ projectId: l.id, kind: "comment", actor: o.actor, path: typeof anchor?.file === "string" ? anchor.file : undefined, detail: o.detail, at: now });
    }
  });
}
