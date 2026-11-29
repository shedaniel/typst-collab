import * as Y from "yjs";
import type { ClientIdentity } from "./types";
import { getFiles } from "./ydoc";

/**
 * Collaboration layer contract (comments, suggestions, pins, activity, agent sessions, attribution).
 *
 * Y.Doc additions (same doc as ydoc.ts):
 *
 *   doc.getMap<Y.Map<unknown>>("threads")   threadId -> Y.Map with keys:
 *        kind: ThreadKind, anchor: ThreadAnchor (plain JSON, replaced wholesale), createdAt: number,
 *        author: ClientIdentity, resolved: boolean, resolvedBy?: ClientIdentity,
 *        suggestion?: SuggestionPayload (plain JSON), messages: Y.Array<ThreadMessage> (plain JSON items, append-only; edits replace the item)
 *   doc.getMap("users")                      RESERVED: Y.PermanentUserData store (maps Yjs clientIDs -> user descriptions) used for
 *                                            per-author attribution (blame). Every client calls `new Y.PermanentUserData(doc)` and
 *                                            `.setUserMapping(doc, doc.clientID, identity.name)`. Do not use this key for anything else.
 *
 * Anchors use Yjs relative positions so they survive concurrent edits. `ThreadAnchor.start/end` are the JSON form
 * (`Y.relativePositionToJSON`) of positions in the file's Y.Text. `quote` is the anchored text at creation time (fallback display
 * if the anchor collapses). Pins are threads with kind "pin" whose start === end (a point).
 *
 * Suggestions: kind "suggestion", anchor = range to replace, `suggestion.replacement` = new text ("" = delete). Accepting applies the
 * replacement to the Y.Text in one transaction (origin "suggestion-accept") and sets status "accepted"; rejecting sets "rejected".
 */
export const YKEY_COLLAB = { threads: "threads", users: "users" } as const;

export type ThreadKind = "comment" | "suggestion" | "pin";

export interface ThreadMessage {
  id: string;
  author: ClientIdentity;
  text: string; // plain text with light markdown (**bold**, `code`, links) rendered by the web app
  createdAt: number;
  editedAt?: number;
}
export interface ThreadAnchor {
  file: string;
  start: unknown; // Y.RelativePosition JSON
  end: unknown;
  quote: string;
}
export interface SuggestionPayload {
  replacement: string;
  status: "open" | "accepted" | "rejected";
}
export interface CommentThread {
  id: string;
  kind: ThreadKind;
  anchor: ThreadAnchor;
  createdAt: number;
  author: ClientIdentity;
  resolved: boolean;
  resolvedBy?: ClientIdentity;
  suggestion?: SuggestionPayload;
  messages: ThreadMessage[];
}

const rnd = () => Math.random().toString(36).slice(2, 10);
export const newId = () => `${Date.now().toString(36)}${rnd()}`;

export const getThreads = (doc: Y.Doc) => doc.getMap<Y.Map<unknown>>(YKEY_COLLAB.threads);

/** Plain snapshot of one thread. */
export function readThread(id: string, m: Y.Map<unknown>): CommentThread {
  return {
    id,
    kind: m.get("kind") as ThreadKind,
    anchor: m.get("anchor") as ThreadAnchor,
    createdAt: m.get("createdAt") as number,
    author: m.get("author") as ClientIdentity,
    resolved: (m.get("resolved") as boolean | undefined) ?? false,
    resolvedBy: m.get("resolvedBy") as ClientIdentity | undefined,
    suggestion: m.get("suggestion") as SuggestionPayload | undefined,
    messages: (m.get("messages") as Y.Array<ThreadMessage> | undefined)?.toArray() ?? [],
  };
}
export const listThreads = (doc: Y.Doc): CommentThread[] =>
  [...getThreads(doc).entries()].map(([id, m]) => readThread(id, m)).sort((a, b) => a.createdAt - b.createdAt);

/** Create a thread anchored to [from,to) (UTF-16 indexes) of `file`. Returns the new thread id. */
export function createThread(
  doc: Y.Doc,
  input: { kind: ThreadKind; file: string; from: number; to: number; author: ClientIdentity; text?: string; replacement?: string },
): string {
  const text = getFiles(doc).get(input.file);
  if (!text) throw new Error(`No such text file: ${input.file}`);
  const id = newId();
  const now = Date.now();
  doc.transact(() => {
    const m = new Y.Map<unknown>();
    getThreads(doc).set(id, m);
    m.set("kind", input.kind);
    m.set("anchor", {
      file: input.file,
      start: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, input.from, 0)),
      end: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, input.to, -1)),
      quote: text.toString().slice(input.from, input.to).slice(0, 500),
    } satisfies ThreadAnchor);
    m.set("createdAt", now);
    m.set("author", input.author);
    m.set("resolved", false);
    if (input.kind === "suggestion") m.set("suggestion", { replacement: input.replacement ?? "", status: "open" } satisfies SuggestionPayload);
    const msgs = new Y.Array<ThreadMessage>();
    m.set("messages", msgs);
    if (input.text) msgs.push([{ id: newId(), author: input.author, text: input.text, createdAt: now }]);
  }, "threads");
  return id;
}

export function addThreadMessage(doc: Y.Doc, threadId: string, author: ClientIdentity, text: string): void {
  const m = getThreads(doc).get(threadId);
  const msgs = m?.get("messages") as Y.Array<ThreadMessage> | undefined;
  if (!msgs) throw new Error("No such thread");
  msgs.push([{ id: newId(), author, text, createdAt: Date.now() }]);
}

export function setThreadResolved(doc: Y.Doc, threadId: string, resolved: boolean, by?: ClientIdentity): void {
  const m = getThreads(doc).get(threadId);
  if (!m) throw new Error("No such thread");
  doc.transact(() => {
    m.set("resolved", resolved);
    if (resolved && by) m.set("resolvedBy", by);
    else m.delete("resolvedBy");
  }, "threads");
}

/** Resolve an anchor to absolute indexes in the current text; null if the file or positions no longer exist. */
export function resolveAnchor(doc: Y.Doc, anchor: ThreadAnchor): { from: number; to: number } | null {
  const s = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(anchor.start), doc);
  const e = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(anchor.end), doc);
  if (!s || !e || s.type !== getFiles(doc).get(anchor.file)) return null;
  return { from: Math.min(s.index, e.index), to: Math.max(s.index, e.index) };
}

/** Apply an open suggestion to the text and mark it accepted (single transaction). */
export function acceptSuggestion(doc: Y.Doc, threadId: string): boolean {
  const m = getThreads(doc).get(threadId);
  const t = m && readThread(threadId, m);
  if (!m || !t || t.kind !== "suggestion" || t.suggestion?.status !== "open") return false;
  const range = resolveAnchor(doc, t.anchor);
  const text = getFiles(doc).get(t.anchor.file);
  if (!range || !text) return false;
  doc.transact(() => {
    text.delete(range.from, range.to - range.from);
    if (t.suggestion!.replacement) text.insert(range.from, t.suggestion!.replacement);
    m.set("suggestion", { ...t.suggestion!, status: "accepted" } satisfies SuggestionPayload);
    m.set("resolved", true);
  }, "suggestion-accept");
  return true;
}

// ---------------------------------------------------------------------------------------------------------------------
// Activity feed (server-recorded; SQLite). REST: GET /api/projects/:id/activity?limit=&before=  ,  SSE: GET /api/projects/:id/activity/stream

export type ActivityKind =
  | "edit" | "create" | "delete" | "rename" | "upload" | "version" | "restore" | "import" | "comment" | "agent-session";
export interface ActivityEvent {
  id: string;
  projectId: string;
  at: number;
  kind: ActivityKind;
  actor: ClientIdentity | null;
  path?: string;
  /** human-readable detail, e.g. "renamed a.typ → b.typ", or "+120 −8 chars" for aggregated edits */
  detail?: string;
  /** for "version"/"restore"/"agent-session": the related version id (agent-session → the pre-session baseline snapshot) */
  versionId?: string;
}

// ---------------------------------------------------------------------------------------------------------------------
// Agent sessions: when an identity with kind "agent" first writes to a project (and no session of that agent is active within the
// last 10 minutes of idleness), the server snapshots the project as a version with kind "agent" and label `Before <agent name>`,
// and records an "agent-session" activity event pointing at it. The web UI uses that baseline for review mode (diff since baseline,
// per-hunk revert, "undo all agent changes").

// ---------------------------------------------------------------------------------------------------------------------
// Export options. POST /api/projects/:id/compile and GET /api/projects/:id/export.pdf accept these as JSON / query params.
export type PdfStandard = "1.4" | "1.5" | "1.6" | "1.7" | "2.0" | "a-1b" | "a-1a" | "a-2b" | "a-2u" | "a-2a" | "a-3b" | "a-3u" | "a-3a" | "a-4" | "a-4e" | "a-4f" | "ua-1";
export interface PdfExportOptions {
  standard?: PdfStandard; // validated against what the installed typst supports
  tagged?: boolean; // accessible tagged PDF (default true when supported)
  pages?: string; // typst page ranges, e.g. "1-3,5"
}

// ---------------------------------------------------------------------------------------------------------------------
// Citation lookup. GET /api/cite/lookup?q=<doi | arXiv id/url | DOI url | ISBN>  ->  CiteLookupResult
export interface CiteLookupResult {
  bibtex: string; // a complete BibTeX entry with a sensible cite key
  key: string;
  title: string;
  authors: string[];
  year?: number;
  source: "crossref" | "arxiv" | "openlibrary";
}
