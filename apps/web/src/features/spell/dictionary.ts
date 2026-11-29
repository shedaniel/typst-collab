import { getDictionary, getMeta } from "@typst-collab/shared";
import type { CollabSession } from "~/features/collab/session";
import { useSpellPrefs, useSpellRuntime } from "./store";

/** Mirrors the shared project dictionary (Y.Array) into the runtime store and nudges the editors to re-scan. */
export function startSpellDictionary(session: CollabSession): () => void {
  const arr = getDictionary(session.doc);
  const meta = getMeta(session.doc);
  const sync = () => {
    const rt = useSpellRuntime.getState();
    rt.set({ projectWords: arr.toArray(), dictVersion: rt.dictVersion + 1 });
  };
  arr.observe(sync);
  meta.observe(sync);
  const unsub = useSpellPrefs.subscribe((s, p) => { if (s.personal !== p.personal) sync(); });
  sync();
  return () => { arr.unobserve(sync); meta.unobserve(sync); unsub(); useSpellRuntime.getState().set({ projectWords: [], ignoredInFile: {} }); };
}

const norm = (w: string) => w.trim().replace(/’/g, "'");

export function addToProject(session: CollabSession, word: string) {
  const w = norm(word);
  const arr = getDictionary(session.doc);
  if (w && !arr.toArray().some((x) => x.toLowerCase() === w.toLowerCase())) arr.push([w]);
}

export function removeFromProject(session: CollabSession, word: string) {
  const arr = getDictionary(session.doc);
  session.doc.transact(() => { arr.toArray().forEach((x, i) => { if (x === word) arr.delete(i, 1); }); });
}

export const addToPersonal = (word: string) => useSpellPrefs.getState().addPersonal(norm(word));

export function ignoreInFile(path: string, word: string) {
  const rt = useSpellRuntime.getState();
  const list = rt.ignoredInFile[path] ?? [];
  if (!list.includes(word.toLowerCase())) rt.set({ ignoredInFile: { ...rt.ignoredInFile, [path]: [...list, word.toLowerCase()] }, dictVersion: rt.dictVersion + 1 });
}

export function setProjectLanguage(session: CollabSession, lang: string) { getMeta(session.doc).set("spellLang", lang); }
