import { safeIdentity } from "~/lib/identitySafe";
import * as Y from "yjs";
import { getFiles, getThreads, listThreads, resolveAnchor, type CommentThread, type ThreadKind } from "@typst-collab/shared";

/** Where a thread sits right now. `orphaned` = its file or anchored text is gone (pins never orphan while the file exists). */
export interface ThreadPlace {
  from: number;
  to: number;
  orphaned: boolean;
}

export interface ThreadEntry extends CommentThread {
  place: ThreadPlace | null;
}

/** Resolve one anchor defensively (peers may write malformed JSON). */
export function placeOf(doc: Y.Doc, t: CommentThread): ThreadPlace | null {
  let r: { from: number; to: number } | null = null;
  try { r = resolveAnchor(doc, t.anchor); } catch { r = null; }
  if (!r) return null;
  const collapsed = r.from === r.to && t.kind !== "pin" && t.anchor.quote.length > 0;
  return { ...r, orphaned: collapsed };
}

export const isOrphaned = (e: ThreadEntry) => !e.place || e.place.orphaned;
export const isOpen = (t: CommentThread) => !t.resolved && (t.kind !== "suggestion" || t.suggestion?.status === "open");

/**
 * Live, cached view of every thread with its resolved place. Thread changes rebuild the list; text edits only re-resolve the threads
 * of the edited file (resolution walks the Y.Text, so it is batched per animation frame).
 */
/** Authors of threads and messages are written into the shared document by whoever commented: only safe name, icon and colour tokens go on. */
function saneThread(t: CommentThread): CommentThread {
  const id = <T extends { name?: unknown; icon?: unknown; color?: unknown }>(a: T | undefined) => (a ? safeIdentity(a) : a);
  return { ...t, author: id(t.author) as CommentThread["author"], resolvedBy: id(t.resolvedBy) as CommentThread["resolvedBy"], messages: Array.isArray(t.messages) ? t.messages.map((m) => ({ ...m, author: id(m.author) as CommentThread["author"] })) : [] };
}

export class ThreadIndex {
  private entries: ThreadEntry[] = [];
  private listeners = new Set<() => void>();
  private dirtyFiles = new Set<string>();
  private dirtyAll = true;
  private frame = 0;
  private version = 0;

  constructor(readonly doc: Y.Doc) {
    getThreads(doc).observeDeep(this.onThreads);
    getFiles(doc).observeDeep(this.onFiles);
    this.flush();
  }

  private onThreads = () => { this.dirtyAll = true; this.schedule(); };
  private onFiles = (events: Y.YEvent<Y.AbstractType<unknown>>[]) => {
    const files = getFiles(this.doc);
    for (const ev of events) {
      if (ev.target === files) { this.dirtyAll = true; break; }
      const path = [...files.entries()].find(([, t]) => t === ev.target)?.[0];
      if (path) this.dirtyFiles.add(path);
    }
    this.schedule();
  };

  private schedule() {
    if (this.frame) return;
    this.frame = typeof requestAnimationFrame === "function" ? requestAnimationFrame(() => this.flush()) : (setTimeout(() => this.flush(), 16) as unknown as number);
  }

  /** Recompute now (also used by tests). */
  flush() {
    this.frame = 0;
    if (this.dirtyAll) {
      this.entries = listThreads(this.doc).filter((t) => t.anchor && typeof t.anchor.file === "string").map((t) => ({ ...saneThread(t), place: placeOf(this.doc, t) }));
    } else if (this.dirtyFiles.size) {
      let changed = false;
      this.entries = this.entries.map((e) => {
        if (!this.dirtyFiles.has(e.anchor.file)) return e;
        const place = placeOf(this.doc, e);
        if (place?.from === e.place?.from && place?.to === e.place?.to && place?.orphaned === e.place?.orphaned) return e;
        changed = true;
        return { ...e, place };
      });
      if (!changed) { this.dirtyFiles.clear(); return; }
    } else return;
    this.dirtyAll = false;
    this.dirtyFiles.clear();
    this.version++;
    this.listeners.forEach((l) => l());
  }

  get list(): ThreadEntry[] { return this.entries; }
  get(id: string) { return this.entries.find((e) => e.id === id) ?? null; }
  snapshot = () => this.version;
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };

  destroy() {
    getThreads(this.doc).unobserveDeep(this.onThreads);
    getFiles(this.doc).unobserveDeep(this.onFiles);
    if (this.frame && typeof cancelAnimationFrame === "function") cancelAnimationFrame(this.frame);
    this.listeners.clear();
  }
}

// ------------------------------------------------------------------------------------------------ filtering (sidebar panel)

export type StatusFilter = "open" | "resolved" | "all";
export type KindFilter = "all" | ThreadKind;
export interface ThreadFilter { status: StatusFilter; kind: KindFilter; mine: boolean; query: string }

/** `mineOf` decides "written by me" (accounts mode compares author ids); without it the display name is compared. */
export function matchesFilter(e: ThreadEntry, f: ThreadFilter, me: string, mineOf: (a: ThreadEntry["author"] | undefined) => boolean = (a) => a?.name === me): boolean {
  if (f.status === "open" && !isOpen(e)) return false;
  if (f.status === "resolved" && isOpen(e)) return false;
  if (f.kind !== "all" && e.kind !== f.kind) return false;
  if (f.mine && !mineOf(e.author) && !e.messages.some((m) => mineOf(m.author))) return false;
  const q = f.query.trim().toLowerCase();
  if (q) {
    const hay = [e.anchor.quote, e.anchor.file, e.author?.name ?? "", e.suggestion?.replacement ?? "", ...e.messages.map((m) => `${m.author?.name ?? ""} ${m.text}`)].join("\n").toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

export interface FileGroup { file: string; threads: ThreadEntry[] }

/** Group by file (alphabetical); inside a file by position, orphaned last, then by creation time. */
export function groupByFile(entries: ThreadEntry[]): FileGroup[] {
  const map = new Map<string, ThreadEntry[]>();
  for (const e of entries) map.set(e.anchor.file, [...(map.get(e.anchor.file) ?? []), e]);
  return [...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([file, threads]) => ({
      file,
      threads: threads.sort((a, b) => {
        const oa = isOrphaned(a) ? 1 : 0, ob = isOrphaned(b) ? 1 : 0;
        return oa - ob || (a.place?.from ?? 0) - (b.place?.from ?? 0) || a.createdAt - b.createdAt;
      }),
    }));
}

export function countThreads(entries: ThreadEntry[]) {
  let open = 0, resolved = 0, comment = 0, suggestion = 0, pin = 0;
  for (const e of entries) {
    if (isOpen(e)) open++; else resolved++;
    if (e.kind === "comment") comment++; else if (e.kind === "suggestion") suggestion++; else pin++;
  }
  return { open, resolved, comment, suggestion, pin, all: entries.length };
}
