import { create } from "zustand";
import { getFiles, getMeta, getWordCountExclude, isTextPath } from "@typst-collab/shared";
import type { CollabSession } from "~/features/collab/session";
import { useUi } from "~/lib/uiStore";
import { countSource, EMPTY, isExcluded, sanitizeGlobs, validGlob, MAX_GLOBS, type CountOptions, type Counts } from "./count";

interface WordCountState {
  perFile: Record<string, Counts>;
  exclude: string[];
  set(p: Partial<Omit<WordCountState, "set">>): void;
}

export const useWordCount = create<WordCountState>((set) => ({ perFile: {}, exclude: [], set: (p) => set(p) }));

export const countOptions = (): CountOptions => {
  const s = useUi.getState();
  return { comments: s.wcComments, raw: s.wcRaw, math: s.wcMath, cjk: s.wcCjk };
};

/**
 * Keeps per-file counts current. Only files whose text changed are re-counted, in idle time and at most a few times a
 * second, so typing is never slowed down; remote edits arrive through the same Y.Doc observers.
 */
export function startWordCountModel(session: CollabSession): () => void {
  const files = getFiles(session.doc);
  const meta = getMeta(session.doc);
  const cache = new Map<string, { text: string; counts: Counts }>();
  const dirty = new Set<string>();
  let all = true;
  let timer = 0;
  let idle = 0;

  const run = () => {
    const opts = countOptions();
    const next: Record<string, Counts> = {};
    files.forEach((yt, path) => {
      if (!isTextPath(path)) return;
      const hit = cache.get(path);
      if (!all && !dirty.has(path) && hit) { next[path] = hit.counts; return; }
      const text = yt.toString();
      if (hit && hit.text === text && !all) { next[path] = hit.counts; return; }
      const counts = countSource(text, path, opts);
      cache.set(path, { text, counts });
      next[path] = counts;
    });
    for (const k of [...cache.keys()]) if (!files.has(k)) cache.delete(k);
    dirty.clear();
    all = false;
    useWordCount.getState().set({ perFile: next, exclude: sanitizeGlobs(getWordCountExclude(session.doc)) });
  };

  const schedule = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      if ("requestIdleCallback" in window) { cancelIdleCallback(idle); idle = requestIdleCallback(run, { timeout: 1500 }); } else run();
    }, 500);
  };

  const onFiles = (events: { path: (string | number)[] }[]) => { for (const e of events) { const k = e.path[0]; if (typeof k === "string") dirty.add(k); else all = true; } schedule(); };
  const onMeta = () => schedule();
  files.observeDeep(onFiles as never);
  meta.observe(onMeta);
  const unsubUi = useUi.subscribe((s, p) => { if (s.wcComments !== p.wcComments || s.wcRaw !== p.wcRaw || s.wcMath !== p.wcMath || s.wcCjk !== p.wcCjk) { cache.clear(); all = true; schedule(); } });
  const onSync = (synced: boolean) => { if (synced) { all = true; schedule(); } };
  session.provider.on("sync", onSync);
  schedule();
  return () => { window.clearTimeout(timer); cancelIdleCallback(idle); files.unobserveDeep(onFiles as never); meta.unobserve(onMeta); unsubUi(); session.provider.off("sync", onSync); };
}

export function totals(perFile: Record<string, Counts>, exclude: string[]): { total: Counts; included: number } {
  let total = EMPTY, included = 0;
  for (const [path, c] of Object.entries(perFile)) {
    if (isExcluded(path, exclude)) continue;
    included++;
    total = { words: total.words + c.words, chars: total.chars + c.chars, charsNoSpace: total.charsNoSpace + c.charsNoSpace };
  }
  return { total, included };
}

/** Validate on write: only acceptable patterns (length, count) reach the shared document. Returns false when something was refused. */
export function setExclusions(session: CollabSession, list: string[]): boolean {
  const clean = sanitizeGlobs(list);
  getMeta(session.doc).set("wordCountExclude", clean);
  return clean.length === new Set(list).size && list.every(validGlob) && new Set(list).size <= MAX_GLOBS;
}
