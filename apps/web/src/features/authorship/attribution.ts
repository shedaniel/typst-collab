import * as Y from "yjs";
import { safeColor, safeIcon, safeName } from "~/lib/identitySafe";
import { getAuthors, type AuthorInfo } from "@typst-collab/shared";
import { aliasApplier, aliasMap, type AuthorAlias } from "./aliases";

/** A stretch of live text written by one Yjs client. Offsets are UTF-16 indexes into the current text. */
export interface Run { from: number; to: number; client: number }

export interface Author { /** stable author id (`h:…`, `agent:…`, or `n:<name>` for older data) */ key: string; name: string; color: string; icon?: string; kind: "human" | "agent" | "server"; /** agents, accounts mode: the person they work for */ owner?: string }

export const SERVER_AUTHOR: Author = { key: "~server", name: "Server / agent", color: "#8b8f98", icon: "robot", kind: "server" };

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

/** The stable id of an `authors` entry; older entries (no `id`) are keyed by name. */
export const authorIdOf = (info: AuthorInfo) => info.id ?? `n:${info.name}`;

/** For each author id, its current entry: the one written last (`at`), so a rename or colour change reaches all past text. */
export function currentByAuthorId(entries: Iterable<[string, AuthorInfo]>): Map<string, AuthorInfo> {
  const byId = new Map<string, AuthorInfo>();
  for (const [, info] of entries) {
    const id = authorIdOf(info);
    const cur = byId.get(id);
    if (!cur || (info.at ?? 0) > (cur.at ?? 0)) byId.set(id, safeAuthor(info)); // entries come from the shared document: only safe tokens go on
  }
  return byId;
}

/** An `authors` entry with a safe name, icon and colour (the owner label too). */
const safeAuthor = (i: AuthorInfo): AuthorInfo => ({ ...i, name: safeName(i.name), icon: safeIcon(i.icon), color: safeColor(i.color), ...(i.ownerName ? { ownerName: safeName(i.ownerName) } : {}) });

const asAuthor = (id: string, rawInfo: AuthorInfo): Author => {
  const info = safeAuthor(rawInfo);
  return asAuthorSafe(id, info);
};
const asAuthorSafe = (id: string, info: AuthorInfo): Author => ({
  key: id, name: info.name, color: info.color, icon: info.icon,
  kind: info.kind === "agent" || / \(agent\)$/.test(info.name) ? "agent" : "human",
  ...(info.ownerName ? { owner: info.ownerName } : {}),
});

/** "claude-code (agent) — shedaniel": the agent's name and the person it works for (accounts mode); plain name otherwise. */
export function agentLabel(name: string, owner?: string | null): string {
  const base = / \(agent\)$/.test(name) ? name : `${name} (agent)`;
  return owner ? `${base} — ${owner}` : base;
}

/**
 * Map client ids to authors: the shared `authors` map first (grouped by stable id, current entry wins), then
 * Y.PermanentUserData, else "Server / agent". Build a new resolver whenever the map changes: it only restyles, runs stay.
 */
export function authorResolver(doc: Y.Doc, pud: Y.PermanentUserData | null, aliases: ReadonlyMap<string, AuthorAlias> = aliasMap()): (client: number) => Author {
  const authors = getAuthors(doc);
  const merged = aliasApplier(doc, aliases);
  const byId = currentByAuthorId(authors.entries());
  const cache = new Map<number, Author>();
  return (client) => {
    let a = cache.get(client);
    if (a) return a;
    const info = authors.get(String(client));
    if (info) a = asAuthor(authorIdOf(info), byId.get(authorIdOf(info)) ?? info);
    else {
      const name = pud?.getUserByClientId(client) ?? null;
      const legacy = name ? byId.get(`n:${name}`) : undefined;
      a = !name ? SERVER_AUTHOR : legacy ? asAuthor(`n:${name}`, legacy) : { key: `n:${name}`, name: safeName(name), color: hashColor(name), kind: / \(agent\)$/.test(name) ? "agent" : "human" };
    }
    a = merged(a);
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
