import * as Y from "yjs";
import { getAuthors } from "@typst-collab/shared";

/** A stretch of live text written by one Yjs client. Offsets are UTF-16 indexes into the current text. */
export interface Run { from: number; to: number; client: number }

export interface Author { key: string; name: string; color: string; kind: "human" | "agent" | "server" }

export const SERVER_AUTHOR: Author = { key: "~server", name: "Server / agent", color: "#8b8f98", kind: "server" };

/**
 * Attribute every live character of `ytext` to the client that inserted it, via `toDelta(snapshot, emptySnapshot, computeYChange)`:
 * against an empty previous snapshot every visible item counts as "added" and carries its id. Works with gc enabled because deleted
 * content is never asked for (only live text is attributed).
 */
export function computeRuns(ytext: Y.Text): Run[] {
  const doc = ytext.doc;
  if (!doc) return [];
  const delta = ytext.toDelta(Y.snapshot(doc), Y.emptySnapshot, (type: "added" | "removed", id: Y.ID) => ({ type, user: id.client })) as {
    insert: unknown; attributes?: { ychange?: { user: number } };
  }[];
  const out: Run[] = [];
  let pos = 0;
  for (const op of delta) {
    const len = typeof op.insert === "string" ? op.insert.length : 1;
    const client = op.attributes?.ychange?.user ?? -1;
    const last = out[out.length - 1];
    if (last && last.client === client && last.to === pos) last.to += len;
    else out.push({ from: pos, to: pos + len, client });
    pos += len;
  }
  return out;
}

/** Index of the first run that ends after `pos` (binary search). */
export function runIndexAt(runs: Run[], pos: number): number {
  let lo = 0, hi = runs.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (runs[mid]!.to <= pos) lo = mid + 1; else hi = mid; }
  return lo;
}

/** Map client ids to people: the shared `authors` map first, then Y.PermanentUserData, else "Server / agent". */
export function authorResolver(doc: Y.Doc, pud: Y.PermanentUserData | null): (client: number) => Author {
  const authors = getAuthors(doc);
  const cache = new Map<number, Author>();
  return (client) => {
    let a = cache.get(client);
    if (a) return a;
    const info = authors.get(String(client));
    const name = info?.name ?? pud?.getUserByClientId(client) ?? null;
    a = !name ? SERVER_AUTHOR : {
      key: name, name,
      color: info?.color ?? hashColor(name),
      kind: info?.kind === "agent" || / \(agent\)$/.test(name) ? "agent" : "human",
    };
    cache.set(client, a);
    return a;
  };
}

const FALLBACK = ["#7c3aed", "#2563eb", "#0891b2", "#059669", "#65a30d", "#d97706", "#dc2626", "#db2777"];
function hashColor(s: string): string {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return FALLBACK[Math.abs(h) % FALLBACK.length]!;
}

/** Names of people (not server / agent writes) who wrote any character in [from, to). */
export function humansIn(runs: Run[], resolve: (client: number) => Author, from: number, to: number): string[] {
  const out = new Set<string>();
  for (let i = runIndexAt(runs, from); i < runs.length && runs[i]!.from < to; i++) {
    const a = resolve(runs[i]!.client);
    if (a.kind === "human") out.add(a.name);
  }
  return [...out];
}

/** Characters per author, largest first (for the legend). */
export function summarize(runs: Run[], resolve: (client: number) => Author): { author: Author; chars: number }[] {
  const m = new Map<string, { author: Author; chars: number }>();
  for (const r of runs) {
    const a = resolve(r.client);
    const e = m.get(a.key) ?? { author: a, chars: 0 };
    e.chars += r.to - r.from;
    m.set(a.key, e);
  }
  return [...m.values()].sort((a, b) => b.chars - a.chars);
}
