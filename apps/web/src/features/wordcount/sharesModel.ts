import { create } from "zustand";
import { getAuthors, getFiles, isTextPath } from "@typst-collab/shared";
import type { CollabSession } from "~/features/collab/session";
import { useUi } from "~/lib/uiStore";
import { countOptions } from "./model";
import { ShareCache } from "./shareCache";
import { useAuthorAliases } from "~/features/authorship/aliases";

interface SharesState {
  /** Words per Yjs client per file (names and colours are resolved at aggregation time). */
  perFile: Record<string, Record<number, number>>;
  /** Bumps when the `authors` map changes (a rename or recolour): re-aggregate, do not recompute. */
  authorsVersion: number;
  /** Being computed right now (first open, or after edits). */
  computing: boolean;
  /** The card (or its status-bar button) is being looked at: only then is anything computed. */
  active: boolean;
}

export const useShares = create<SharesState>(() => ({ perFile: {}, authorsVersion: 0, computing: false, active: false }));

const SLICE_MS = 8;   // never hold the main thread longer than this at a time
const DEBOUNCE_MS = 400;
const GRACE_MS = 4000;

let controller: { setActive(on: boolean): void } | null = null;
let graceTimer = 0;

/** Ask for the breakdown to be computed and kept current (the popover is open or being hovered); release shortly after. */
export function wantShares(on: boolean) {
  window.clearTimeout(graceTimer);
  if (on) controller?.setActive(true);
  else graceTimer = window.setTimeout(() => controller?.setActive(false), GRACE_MS);
}

/**
 * Per-file author word counts, lazily: nothing runs until `wantShares(true)`. Edited files are marked dirty by Yjs events and
 * recomputed in small time slices after a short debounce, so typing is never blocked; a reopen with nothing dirty is instant.
 */
export function startSharesModel(session: CollabSession): () => void {
  const files = getFiles(session.doc);
  const authors = getAuthors(session.doc);
  const cache = new ShareCache();
  const dirty = new Set<string>();
  let timer = 0;
  let slice = 0;
  let active = false;

  const publish = () => {
    const perFile: Record<string, Record<number, number>> = {};
    files.forEach((_yt, path) => { const c = cache.get(path); if (c) perFile[path] = c; });
    useShares.setState({ perFile, computing: false });
  };

  const work = () => {
    slice = 0;
    const opts = countOptions();
    const t0 = performance.now();
    const pending: string[] = [];
    files.forEach((_yt, path) => { if (isTextPath(path) && (!cache.has(path) || dirty.has(path))) pending.push(path); });
    for (const path of pending) {
      if (performance.now() - t0 > SLICE_MS) { slice = window.setTimeout(work, 0); return; }
      cache.invalidate(path);
      const yt = files.get(path);
      if (yt) cache.ensure(path, yt, opts);
      dirty.delete(path);
    }
    cache.forget((p) => files.has(p));
    publish();
  };

  const schedule = (delay = DEBOUNCE_MS) => {
    if (!active) return;
    window.clearTimeout(timer); window.clearTimeout(slice);
    useShares.setState({ computing: true });
    timer = window.setTimeout(work, delay);
  };

  const onFiles = (events: { path: (string | number)[] }[]) => {
    for (const e of events) { const k = e.path[0]; if (typeof k === "string") dirty.add(k); else files.forEach((_y, p) => dirty.add(p)); }
    schedule();
  };
  const onAuthors = () => useShares.setState((s) => ({ authorsVersion: s.authorsVersion + 1 }));
  files.observeDeep(onFiles as never);
  authors.observe(onAuthors);
  session.doc.getMap("users").observeDeep(onAuthors);
  const unsubAliases = useAuthorAliases.subscribe((s, p) => { if (s.version !== p.version) onAuthors(); });
  const unsubUi = useUi.subscribe((s, p) => { if (s.wcComments !== p.wcComments || s.wcRaw !== p.wcRaw || s.wcMath !== p.wcMath || s.wcCjk !== p.wcCjk) { cache.clear(); schedule(150); } });

  controller = {
    setActive(on) {
      if (on === active) { if (on && !useShares.getState().active) useShares.setState({ active: true }); return; }
      active = on;
      useShares.setState({ active: on });
      if (on) schedule(0); else { window.clearTimeout(timer); window.clearTimeout(slice); useShares.setState({ computing: false }); }
    },
  };
  return () => {
    window.clearTimeout(timer); window.clearTimeout(slice); window.clearTimeout(graceTimer);
    files.unobserveDeep(onFiles as never); authors.unobserve(onAuthors); session.doc.getMap("users").unobserveDeep(onAuthors); unsubUi(); unsubAliases();
    controller = null;
    useShares.setState({ perFile: {}, active: false, computing: false });
  };
}
