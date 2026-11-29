import * as Y from "yjs";
import { getAuthors, YKEY_COLLAB } from "@typst-collab/shared";
import type { CollabSession } from "~/features/collab/session";
import { useIdentity } from "~/lib/identity";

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

  const write = () => {
    if (!session.isSynced) { state = "pending"; return; }
    state = "done";
    const { name, icon, color, kind } = useIdentity.getState().identity;
    doc.transact(() => getAuthors(doc).set(String(doc.clientID), { name, icon, color, kind: kind ?? "human" }), ORIGIN);
    if (mappedName !== name) { mappedName = name; pud.setUserMapping(doc, doc.clientID, name, { filter: () => false }); }
  };
  const onUpdate = (_u: Uint8Array, origin: unknown) => {
    if (state !== "idle" || origin === session.provider || origin === ORIGIN) return;
    state = "pending";
    queueMicrotask(write);
  };
  const onSync = (synced: boolean) => { if (synced && state === "pending") write(); };
  const unsub = useIdentity.subscribe((s, prev) => {
    const a = s.identity, b = prev.identity;
    if (state === "done" && (a.name !== b.name || a.color !== b.color || a.icon !== b.icon)) write();
  });
  doc.on("update", onUpdate);
  session.provider.on("sync", onSync);
  return () => { doc.off("update", onUpdate); session.provider.off("sync", onSync); unsub(); };
}
