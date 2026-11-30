/**
 * Per-agent virtual Yjs client ids, so blame can tell which agent wrote which text.
 *
 * Server-side writes normally all carry the server doc's own `clientID`. For an actor with `kind: "agent"`, `DocManager.transact`
 * switches `doc.clientID` to a deterministic per-agent id for exactly that one (synchronous, outermost) transaction and restores the
 * server's id afterwards. Yjs derives new item ids from `doc.clientID` and continues each client's clock from the store, and the
 * "foreign client uses my id" check only runs for remote transactions, so switching between local transactions is safe as long as
 * only this server ever writes with those ids. Nothing async can run in between: transactions are synchronous and JS is single-threaded.
 *
 * Each id is registered like a browser session registers itself: `Y.PermanentUserData.setUserMapping(doc, id, actor.name,
 * {filter: () => false})` (once per id; the call attaches observers, so it is never repeated) and an `authors` entry (written once,
 * so the colour stays stable).
 */
import * as Y from "yjs";
import { AGENT_ICON, getAuthors, YKEY_COLLAB, type AuthorInfo, type ClientIdentity } from "@typst-collab/shared";

const slug = (name: string) => name.replace(/\s*\(agent\)\s*$/i, "").trim().toLowerCase();

/**
 * Stable author id of an agent, shared by all its client ids: `agent:<ownerId>:<name>` when the agent works for an account (so two
 * accounts' same-named agents are different authors), the old `agent:<name>` otherwise (`none` mode, and entries written before P4).
 */
export const agentAuthorId = (actor: Pick<ClientIdentity, "name" | "authorId" | "ownerId">) =>
  actor.authorId?.startsWith("agent:") ? actor.authorId : actor.ownerId ? `agent:${actor.ownerId}:${slug(actor.name)}` : `agent:${slug(actor.name)}`;

export interface AgentClients {
  pud: Y.PermanentUserData | null;
  /** agent author id (`agent:<owner>:<name>`; the plain name in `none` mode) -> virtual client id (this doc) */
  ids: Map<string, number>;
  /** ids already registered in PermanentUserData + authors during this load */
  registered: Set<number>;
}

export const newAgentClients = (): AgentClients => ({ pud: null, ids: new Map(), registered: new Set() });

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

export function permanentUsers(doc: Y.Doc, st: AgentClients): Y.PermanentUserData {
  st.pud ??= new Y.PermanentUserData(doc, doc.getMap(YKEY_COLLAB.users));
  return st.pud;
}

/**
 * The agent's virtual client id in this project's doc. An id already registered for this agent name (persisted in the doc) wins, so
 * the id stays the same across restarts even if a collision forced a salted hash; otherwise hash(projectId, name, salt), avoiding 0,
 * the server's own id, ids present in the store, awareness ids and ids registered to anyone else.
 */
export function agentClientId(doc: Y.Doc, st: AgentClients, projectId: string, actor: ClientIdentity, serverId: number, awarenessIds: Iterable<number>): number {
  const aid = agentAuthorId(actor);
  const cached = st.ids.get(aid);
  if (cached !== undefined) return cached;
  const pud = permanentUsers(doc, st);
  const authors = getAuthors(doc);
  for (const [id, name] of pud.clients) {
    const a = authors.get(String(id));
    if (name === actor.name && a?.kind === "agent" && (a.id ?? `agent:${slug(a.name)}`) === aid) { st.ids.set(aid, id); return id; }
  }
  const taken = new Set(awarenessIds);
  for (let salt = 0; ; salt++) {
    const id = fnv1a(`${projectId}\0${aid}\0${salt}`); // the owner is part of the author id: two accounts' agents never share a client id
    if (id === 0 || id === serverId || taken.has(id) || doc.store.clients.has(id) || pud.clients.has(id) || authors.has(String(id))) continue;
    st.ids.set(aid, id);
    return id;
  }
}

/** Register `id` for `actor` (inside the agent's transaction): PermanentUserData mapping + authors entry, each only once. */
export function registerAgentClient(doc: Y.Doc, st: AgentClients, id: number, actor: ClientIdentity) {
  if (st.registered.has(id)) return;
  const pud = permanentUsers(doc, st);
  if (pud.clients.get(id) !== actor.name) pud.setUserMapping(doc, id, actor.name, { filter: () => false });
  const authors = getAuthors(doc);
  if (!authors.has(String(id))) {
    // Format agreed with the web app: `id` groups every clientID of one author; the entry with the newest `at` wins for colour/name.
    const entry: AuthorInfo = { id: agentAuthorId(actor), name: actor.name, icon: actor.icon || AGENT_ICON, color: actor.color, kind: "agent", at: Date.now(), ...(actor.ownerId ? { ownerId: actor.ownerId, ownerName: actor.ownerName } : {}) };
    authors.set(String(id), entry);
  }
  st.registered.add(id);
}
