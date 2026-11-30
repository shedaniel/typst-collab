import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import * as Y from "yjs";
import type { AwarenessState, TreeEntry } from "@typst-collab/shared";
import { getAssets, getDirs, getFiles, getMainFile, getMeta } from "@typst-collab/shared";
import type { CollabSession } from "./session";

export const SessionContext = createContext<CollabSession | null>(null);

export function useSession(): CollabSession {
  const s = useContext(SessionContext);
  if (!s) throw new Error("useSession outside <SessionContext>");
  return s;
}

export function useConnection(session: CollabSession) {
  const key = useSyncExternalStore(session.subscribe, session.snapshot);
  const [status, synced, denied, closed, quiet, ...why] = key.split("|");
  return { status: status as "connecting" | "connected" | "disconnected", synced: synced === "true", denied: denied || null, closed: closed ? Number(closed) : null, quiet: quiet === "1", closedReason: why.join("|") || null };
}

/** Subscribe to Y.AbstractType changes with a cheap version counter. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function useYVersion(types: Y.AbstractType<any>[], deep = false) {
  const [v, setV] = useState(0);
  useEffect(() => {
    const bump = () => setV((n) => n + 1);
    for (const t of types) deep ? t.observeDeep(bump) : t.observe(bump);
    // Anything applied between this render and now (a BroadcastChannel update from another tab, a fast websocket
    // sync) happened before we were listening: re-read once so the view is never stuck on a stale, empty state.
    bump();
    return () => { for (const t of types) deep ? t.unobserveDeep(bump) : t.unobserve(bump); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, types);
  return v;
}

/** Live project tree derived from the Y.Doc (files, assets and explicit dirs). */
export function useProjectEntries(session: CollabSession): TreeEntry[] {
  const doc = session.doc;
  const files = getFiles(doc), assets = getAssets(doc), dirs = getDirs(doc);
  const v = useYVersion([files, assets, dirs]);
  return useMemo(() => {
    void v;
    const out: TreeEntry[] = [];
    files.forEach((t, path) => out.push({ path, type: "file", size: t.length }));
    assets.forEach((m, path) => out.push({ path, type: "asset", size: m.size, mime: m.mime, updatedAt: m.updatedAt }));
    dirs.forEach((_, path) => out.push({ path, type: "dir" }));
    return out;
  }, [v, files, assets, dirs]);
}

export function useMainFile(session: CollabSession): string {
  const meta = getMeta(session.doc);
  useYVersion([meta]);
  return getMainFile(session.doc);
}

export interface Collaborator {
  clientId: number;
  user: AwarenessState["user"];
  file: string | null;
  isSelf: boolean;
}

/** Presence list from awareness, deduplicated so the same browser (multiple tabs) shows once per client. */
export function useCollaborators(session: CollabSession): Collaborator[] {
  const [list, setList] = useState<Collaborator[]>([]);
  useEffect(() => {
    const aw = session.awareness;
    const read = () => {
      const out: Collaborator[] = [];
      aw.getStates().forEach((raw, clientId) => {
        const st = raw as Partial<AwarenessState>;
        if (!st.user) return;
        out.push({ clientId, user: st.user, file: st.file ?? null, isSelf: clientId === aw.clientID });
      });
      out.sort((a, b) => Number(b.isSelf) - Number(a.isSelf) || a.clientId - b.clientId);
      setList(out);
    };
    read();
    aw.on("change", read);
    return () => aw.off("change", read);
  }, [session]);
  return list;
}

/** A Y.Text for `path`, or null if it does not exist (yet). */
export function useYText(session: CollabSession, path: string | null): Y.Text | null {
  const files = getFiles(session.doc);
  useYVersion([files]);
  return path ? files.get(path) ?? null : null;
}
