import * as Y from "yjs";
import { getAuthors, YKEY_COLLAB } from "@typst-collab/shared";
import type { CollabSession } from "~/features/collab/session";
import { authorId, useIdentity } from "~/lib/identity";
import { canEditNow } from "~/features/auth/access";
import { useStorageNotice } from "~/features/auth/storageNotice";
import { currentByAuthorId } from "./attribution";

const ORIGIN = "authorship";
const puds = new WeakMap<Y.Doc, Y.PermanentUserData>();

/** The doc's Y.PermanentUserData (one per doc). */
export function permanentUsers(doc: Y.Doc): Y.PermanentUserData {
  let p = puds.get(doc);
  if (!p) { p = new Y.PermanentUserData(doc, doc.getMap(YKEY_COLLAB.users)); puds.set(doc, p); }
  return p;
}

/**
 * Registers this session's clientID for blame the first time it edits (read-only visitors add nothing to the doc), and keeps the
 * name / colour current when the user changes them. Delete sets are not recorded (filter → false): only live text is attributed,
 * which keeps the `users` map from growing with every deletion.
 */
export function startAuthorRegistry(session: CollabSession): () => void {
  const doc = session.doc;
  const pud = permanentUsers(doc);
  let state: "idle" | "pending" | "done" = "idle";
  let mappedName = "";

  /** This author's current entry across all of their past sessions (null when they have never edited this project). */
  const mine = () => currentByAuthorId(getAuthors(doc).entries()).get(authorId()) ?? null;
  const stale = () => {
    const cur = mine(), id = useIdentity.getState().identity;
    return !!cur && (cur.name !== id.name || cur.color !== id.color || cur.icon !== id.icon);
  };

  const write = () => {
    if (!canEditNow()) return; // read-only roles cannot write the document (the server would drop it)
    // the owner is over their limit: the server removes anything that adds content, and our entry would be refused (a false "Not saved" for someone who only deleted text)
    if (useStorageNotice.getState().base === "hard") { state = "idle"; return; }
    if (!session.isSynced) { state = "pending"; return; }
    state = "done";
    const { name, icon, color, kind } = useIdentity.getState().identity;
    doc.transact(() => getAuthors(doc).set(String(doc.clientID), { id: authorId(), name, icon, color, kind: kind ?? "human", at: Date.now() }), ORIGIN);
    if (mappedName !== name) { mappedName = name; pud.setUserMapping(doc, doc.clientID, name, { filter: () => false }); }
  };
  const onUpdate = (_u: Uint8Array, origin: unknown) => {
    if (state !== "idle" || origin === session.provider || origin === ORIGIN) return;
    state = "pending";
    queueMicrotask(write);
  };
  const onSync = (synced: boolean) => {
    if (!synced) return;
    if (state === "pending") write();
    // identity changed since this author's last session: bring all of their past text up to date, even before editing
    else if (state === "idle" && stale()) write();
  };
  const unsub = useIdentity.subscribe((s, prev) => {
    const a = s.identity, b = prev.identity;
    if (a.name === b.name && a.color === b.color && a.icon === b.icon) return;
    if (state === "done" || (state === "idle" && mine())) write();
  });
  doc.on("update", onUpdate);
  session.provider.on("sync", onSync);
  if (session.isSynced) onSync(true);
  return () => { doc.off("update", onUpdate); session.provider.off("sync", onSync); unsub(); };
}
