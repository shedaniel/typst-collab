import { create } from "zustand";
import { getAuthors, type AuthorInfo } from "@typst-collab/shared";
import type { CollabSession } from "~/features/collab/session";
import { authorIdOf, currentByAuthorId } from "./attribution";
import { aliasApplier, useAuthorAliases } from "./aliases";

/**
 * Who is who in the open project, by the shared `authors` map: lets anything that stored an identity at some point (comment
 * authors, activity, versions, review) show the author's CURRENT name, icon and colour. `version` bumps on every map change
 * (local or remote), so subscribers re-render without any reload.
 */
export const useAuthorDirectory = create<{ version: number }>(() => ({ version: 0 }));

let byName = new Map<string, AuthorInfo>();

/** name -> that author's current entry (a name seen in any past entry leads to the author's latest). */
export function indexAuthors(entries: Iterable<[string, AuthorInfo]>): Map<string, AuthorInfo> {
  const list = [...entries];
  const current = currentByAuthorId(list);
  const out = new Map<string, AuthorInfo>();
  for (const [, info] of list) { const cur = current.get(authorIdOf(info)); if (cur) out.set(info.name, cur); }
  return out;
}

export function watchAuthors(session: CollabSession): () => void {
  const map = getAuthors(session.doc);
  const rebuild = () => {
    byName = indexAuthors(map.entries());
    // names that were merged into somebody else show as that person (comments, activity, versions)
    const apply = aliasApplier(session.doc);
    for (const [name, info] of byName) {
      const t = apply({ key: authorIdOf(info), name: info.name, color: info.color, icon: info.icon, kind: "human" });
      if (t.key !== authorIdOf(info)) byName.set(name, { ...info, id: t.key, name: t.name, icon: t.icon ?? info.icon, color: t.color });
    }
    useAuthorDirectory.setState((s) => ({ version: s.version + 1 })); };
  rebuild();
  map.observe(rebuild);
  const unsubAliases = useAuthorAliases.subscribe((s, p) => { if (s.version !== p.version) rebuild(); });
  return () => { unsubAliases(); map.unobserve(rebuild); byName = new Map(); useAuthorDirectory.setState((s) => ({ version: s.version + 1 })); };
}

/** The current identity for something that stored name/icon/colour earlier; unknown names pass through unchanged. */
export function currentIdentity<T extends { name: string; icon: string; color: string }>(identity: T): T {
  const cur = byName.get(identity.name);
  return cur ? { ...identity, name: cur.name, icon: cur.icon, color: cur.color } : identity;
}
