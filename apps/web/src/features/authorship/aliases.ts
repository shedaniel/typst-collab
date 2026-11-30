import { create } from "zustand";
import { getAuthors } from "@typst-collab/shared";
import type * as Y from "yjs";
import { authApi } from "~/features/auth/authApi";
import { currentByAuthorId, type Author } from "./attribution";

/**
 * Author aliases: the project owner (or a manager, or an administrator) can say "this old anonymous author is really that person" or
 * "these two authors are the same". The server stores them (`PUT /api/projects/:id/authors/aliases`); everything that shows
 * authorship (tint, legend, hover cards, word shares, the status bar) resolves an author through `resolveAlias` so the merged
 * result is what everybody sees, and only managers get the dialog to change it.
 */
export interface ServerAuthor { id: string; name: string; icon: string; color: string; kind: "human" | "agent" | "server"; userId?: string; ownerName?: string | null; lastSeenAt?: number }
export interface AuthorAlias { fromId: string; toUserId?: string; toAuthorId?: string; toName?: string; toIcon?: string; toColor?: string; createdBy?: string; createdAt?: number }
export type AliasTo = { userId: string } | { authorId: string } | null;

const MAX_CHAIN = 6;

/** Follow `author` through the aliases to whoever it ended up as (cycles and long chains stop where they are). */
export function resolveAlias(aliases: ReadonlyMap<string, AuthorAlias>, author: Author, byId: (id: string) => Author | undefined): Author {
  let cur = author;
  const seen = new Set<string>();
  for (let i = 0; i < MAX_CHAIN; i++) {
    const a = aliases.get(cur.key);
    if (!a || seen.has(cur.key)) return cur;
    seen.add(cur.key);
    let next: Author | undefined;
    if (a.toUserId) next = byId(`u:${a.toUserId}`) ?? { key: `u:${a.toUserId}`, name: a.toName ?? cur.name, color: a.toColor ?? cur.color, ...(a.toIcon ?? cur.icon ? { icon: a.toIcon ?? cur.icon } : {}), kind: "human" };
    else if (a.toAuthorId) next = byId(a.toAuthorId) ?? (a.toName ? { key: a.toAuthorId, name: a.toName, color: a.toColor ?? cur.color, ...(a.toIcon ?? cur.icon ? { icon: a.toIcon ?? cur.icon } : {}), kind: cur.kind } : undefined);
    if (!next) return cur;
    cur = next;
  }
  return cur;
}

/** Would pointing `fromId` at `toId` make a loop (`toId` already leads back to `fromId`)? */
export function wouldCycle(aliases: ReadonlyMap<string, AuthorAlias>, fromId: string, toId: string): boolean {
  let id: string | undefined = toId;
  for (let i = 0; i < MAX_CHAIN * 2 && id; i++) {
    if (id === fromId) return true;
    const a = aliases.get(id);
    id = a?.toAuthorId ?? (a?.toUserId ? `u:${a.toUserId}` : undefined);
  }
  return false;
}

interface AliasState { available: boolean | null; authors: ServerAuthor[]; aliases: AuthorAlias[]; version: number }
export const useAuthorAliases = create<AliasState>(() => ({ available: null, authors: [], aliases: [], version: 0 }));
let current: ReadonlyMap<string, AuthorAlias> = new Map();
export const aliasMap = () => current;

export function setAliasData(authors: ServerAuthor[], aliases: AuthorAlias[]) {
  current = new Map(aliases.map((a) => [a.fromId, a]));
  useAuthorAliases.setState((s) => ({ available: true, authors, aliases, version: s.version + 1 }));
}

/** An applier for one document: `(author) => the author it was merged into` (or itself), against the current aliases. */
export function aliasApplier(doc: Y.Doc, aliases: ReadonlyMap<string, AuthorAlias> = current): (a: Author) => Author {
  if (aliases.size === 0) return (a) => a;
  const info = currentByAuthorId(getAuthors(doc).entries());
  const byId = (id: string): Author | undefined => {
    const i = info.get(id);
    return i ? { key: id, name: i.name, color: i.color, icon: i.icon, kind: i.kind === "agent" || / \(agent\)$/.test(i.name) ? "agent" : "human", ...(i.ownerName ? { owner: i.ownerName } : {}) } : undefined;
  };
  return (a) => resolveAlias(aliases, a, byId);
}

let loadedFor: string | null = null;
export async function refreshAuthorAliases(projectId: string): Promise<void> {
  try {
    const r = await authApi.authors(projectId);
    if (loadedFor !== projectId) return;
    setAliasData(r.authors ?? [], r.aliases ?? []);
  } catch {
    // no such API (or no access): the feature is off and nothing is aliased
    if (loadedFor === projectId && useAuthorAliases.getState().available !== true) useAuthorAliases.setState({ available: false });
  }
}

/** Load the project's aliases for the workspace's lifetime; `refreshAuthorAliases` re-reads them when the server says they changed. */
export function startAuthorAliases(projectId: string): () => void {
  loadedFor = projectId;
  current = new Map();
  useAuthorAliases.setState((s) => ({ available: null, authors: [], aliases: [], version: s.version + 1 }));
  void refreshAuthorAliases(projectId);
  return () => { loadedFor = null; current = new Map(); useAuthorAliases.setState((s) => ({ available: null, authors: [], aliases: [], version: s.version + 1 })); };
}
export const currentAliasProject = () => loadedFor;

/* ------------------------------------------------------------ the dialog's model (pure, so it can be tested) */

export interface AuthorRow { id: string; name: string; icon?: string; color: string; kind: "human" | "agent" | "server"; words: number; /** accounts cannot be re-assigned */ reassignable: boolean; alias?: AuthorAlias; owner?: string | null }

const isAccountId = (id: string) => id.startsWith("u:");
const plain = (n: string) => n.replace(/ \(agent\)$/, "").trim().toLowerCase();

/** One row per author: the words come from the un-aliased shares, the identity from the document / server list. */
export function buildAuthorRows(server: ServerAuthor[], raw: { key: string; author: Author; words: number }[], aliases: ReadonlyMap<string, AuthorAlias>): AuthorRow[] {
  const rows = new Map<string, AuthorRow>();
  for (const r of raw) rows.set(r.key, { id: r.key, name: r.author.name, icon: r.author.icon, color: r.author.color, kind: r.author.kind, words: r.words, reassignable: !isAccountId(r.key), owner: r.author.owner });
  for (const s of server) {
    const e = rows.get(s.id);
    if (e) { e.reassignable = !isAccountId(s.id) && !s.userId; continue; }
    rows.set(s.id, { id: s.id, name: s.name, icon: s.icon, color: s.color, kind: s.kind, words: 0, reassignable: !isAccountId(s.id) && !s.userId, owner: s.ownerName });
  }
  for (const r of rows.values()) { const a = aliases.get(r.id); if (a) r.alias = a; }
  return [...rows.values()].sort((a, b) => b.words - a.words || a.name.localeCompare(b.name));
}

/** Groups of authors that share a name (ignoring "(agent)" and case): the likely duplicates. */
export function sameNameGroups(rows: AuthorRow[]): AuthorRow[][] {
  const g = new Map<string, AuthorRow[]>();
  for (const r of rows) { if (r.kind === "server" || r.alias) continue; const k = plain(r.name); if (k) g.set(k, [...(g.get(k) ?? []), r]); }
  return [...g.values()].filter((l) => l.length > 1 && l.some((r) => r.reassignable && !r.alias));
}

/** Merge each group into its biggest member (an account first, since only the others can move); returns the PUTs to make. */
export function mergePlan(groups: AuthorRow[][], aliases: ReadonlyMap<string, AuthorAlias>): { fromId: string; toId: string }[] {
  const out: { fromId: string; toId: string }[] = [];
  for (const g of groups) {
    const target = [...g].sort((a, b) => Number(isAccountId(b.id)) - Number(isAccountId(a.id)) || b.words - a.words)[0]!;
    for (const r of g) {
      if (r.id === target.id || !r.reassignable || r.alias) continue;
      if (wouldCycle(aliases, r.id, target.id)) continue;
      out.push({ fromId: r.id, toId: target.id });
    }
  }
  return out;
}
