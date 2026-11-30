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
 *   doc.getMap<AuthorInfo>("authors")        String(clientID) -> AuthorInfo (name/icon/colour/stable author id of the session that owns that clientID).
 *                                            Written by the web app the first time a session edits, and again when the user renames;
 *                                            lets blame show current names and colours. Clients without an entry fall back to the
 *                                            PermanentUserData name; unmapped clientIDs (server REST/MCP writes) are "Server / agent".
 *
 * Anchors use Yjs relative positions so they survive concurrent edits. `ThreadAnchor.start/end` are the JSON form
 * (`Y.relativePositionToJSON`) of positions in the file's Y.Text. `quote` is the anchored text at creation time (fallback display
 * if the anchor collapses). Pins are threads with kind "pin" whose start === end (a point).
 *
 * Suggestions: kind "suggestion", anchor = range to replace, `suggestion.replacement` = new text ("" = delete). Accepting applies the
 * replacement to the Y.Text in one transaction (origin "suggestion-accept") and sets status "accepted"; rejecting sets "rejected".
 */
export const YKEY_COLLAB = { threads: "threads", users: "users", authors: "authors" } as const;

/**
 * One `authors` entry. `id` is the STABLE author id shared by every clientID (session) of one author: humans `h:<random>`
 * (persisted per browser), agents `agent:<lowercased name>`. `at` is when the entry was written; for one `id` the entry with the
 * greatest `at` (missing = 0) is the author's current name / icon / colour, which restyles all of that author's past text.
 * Entries without `id` (older data) are keyed by name (`n:<name>`).
 */
export type AuthorInfo = Pick<ClientIdentity, "name" | "icon" | "color" | "kind"> & { id?: string; at?: number; /** agents: the account they work for (id `agent:<ownerId>:<name>`) */ ownerId?: string; ownerName?: string };
export const getAuthors = (doc: Y.Doc) => doc.getMap<AuthorInfo>(YKEY_COLLAB.authors);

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

/** Replace the text of one message in place (sets `editedAt`). Returns false if the thread or message is gone. */
export function editThreadMessage(doc: Y.Doc, threadId: string, messageId: string, text: string): boolean {
  const msgs = getThreads(doc).get(threadId)?.get("messages") as Y.Array<ThreadMessage> | undefined;
  const i = msgs?.toArray().findIndex((x) => x.id === messageId) ?? -1;
  if (!msgs || i < 0) return false;
  const prev = msgs.get(i);
  doc.transact(() => {
    msgs.delete(i, 1);
    msgs.insert(i, [{ ...prev, text, editedAt: Date.now() }]);
  }, "threads");
  return true;
}

/** Remove a whole thread (messages included). */
export function deleteThread(doc: Y.Doc, threadId: string): void {
  doc.transact(() => getThreads(doc).delete(threadId), "threads");
}

/** Mark an open suggestion rejected (and the thread resolved). Returns false if it is not an open suggestion. */
export function rejectSuggestion(doc: Y.Doc, threadId: string, by?: ClientIdentity): boolean {
  const m = getThreads(doc).get(threadId);
  const s = m?.get("suggestion") as SuggestionPayload | undefined;
  if (!m || m.get("kind") !== "suggestion" || s?.status !== "open") return false;
  doc.transact(() => {
    m.set("suggestion", { ...s, status: "rejected" } satisfies SuggestionPayload);
    m.set("resolved", true);
    if (by) m.set("resolvedBy", by);
  }, "threads");
  return true;
}

/**
 * File moves replace the moved Y.Text with a fresh one, which kills relative positions. Call `captureThreadRanges` inside the move
 * transaction *before* deleting the old texts, then `retargetThreads` after the new texts exist: anchors of moved files are re-created
 * at the same offsets in the new text and `anchor.file` is updated. Threads whose range could not be resolved keep their old anchor
 * (they show as orphaned).
 */
export function captureThreadRanges(doc: Y.Doc, paths: Iterable<string>): Map<string, { from: number; to: number }> {
  const wanted = new Set(paths);
  const out = new Map<string, { from: number; to: number }>();
  getThreads(doc).forEach((m, id) => {
    const a = m.get("anchor") as ThreadAnchor | undefined;
    if (!a || !wanted.has(a.file)) return;
    try { const r = resolveAnchor(doc, a); if (r) out.set(id, r); } catch { /* malformed anchor */ }
  });
  return out;
}

export function retargetThreads(doc: Y.Doc, moves: Map<string, string>, ranges: Map<string, { from: number; to: number }>): void {
  const files = getFiles(doc);
  getThreads(doc).forEach((m, id) => {
    const a = m.get("anchor") as ThreadAnchor | undefined;
    const to = a && moves.get(a.file);
    const r = ranges.get(id);
    const text = to ? files.get(to) : undefined;
    if (!a || !to || !r || !text) return;
    const from = Math.min(r.from, text.length), end = Math.min(r.to, text.length);
    m.set("anchor", {
      ...a,
      file: to,
      start: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, from, 0)),
      end: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, end, -1)),
    } satisfies ThreadAnchor);
  });
}

/** Anchor JSON for [from,to) of `text` (same association rules as `createThread`). */
export function makeAnchor(text: Y.Text, file: string, from: number, to: number): ThreadAnchor {
  return {
    file,
    start: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, from, 0)),
    end: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, to, -1)),
    quote: text.toString().slice(from, to).slice(0, 500),
  };
}

/**
 * Move a thread to [from,to) of `file` (messages, status and author are kept; `quote` becomes the new text). Used to re-anchor
 * orphaned threads and threads inside text that was cut and pasted elsewhere (move_lines). Call inside a transaction when
 * combined with the text change.
 */
export function setThreadAnchor(doc: Y.Doc, threadId: string, file: string, from: number, to: number): void {
  const m = getThreads(doc).get(threadId);
  const text = getFiles(doc).get(file);
  if (!m) throw new Error("No such thread");
  if (!text) throw new Error(`No such text file: ${file}`);
  m.set("anchor", makeAnchor(text, file, from, to));
}

/**
 * True when the thread's anchored text is gone: the file/position no longer resolves, or a non-empty anchor collapsed to an
 * empty range because its text was deleted (Yjs relative positions survive deletions but then point at the same index).
 */
export function isAnchorLost(doc: Y.Doc, t: Pick<CommentThread, "kind" | "anchor">): boolean {
  let r: { from: number; to: number } | null = null;
  try { r = resolveAnchor(doc, t.anchor); } catch { return true; }
  return !r || (t.kind !== "pin" && r.from === r.to && (t.anchor.quote ?? "") !== "");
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

/**
 * Apply an open suggestion to the text and mark it accepted (single transaction). `origin` defaults to "suggestion-accept"; the web
 * editor passes its Y.UndoManager so the accept (text + status) lands on the undo stack as one step.
 */
export function acceptSuggestion(doc: Y.Doc, threadId: string, origin: unknown = "suggestion-accept"): boolean {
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
  }, origin);
  return true;
}

// ---------------------------------------------------------------------------------------------------------------------
// Activity feed (server-recorded; SQLite). REST: GET /api/projects/:id/activity?limit=&before=  ,  SSE: GET /api/projects/:id/activity/stream

export type ActivityKind =
  | "edit" | "create" | "delete" | "rename" | "upload" | "version" | "restore" | "import" | "comment" | "agent-session"
  /** SSE only (never stored / listed): an agent change was recorded; `versionId` = sessionId, `path`, `detail` e.g. "edit main.typ". */
  | "agent-change"
  /** Not stored: the project's author aliases changed (refetch `GET /api/projects/:id/authors`). */
  | "authors";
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

// Agent change log: what the agent itself did (not the diff baseline→current, which would include later human edits).
// REST: GET /api/projects/:id/agent-sessions  ,  GET /api/projects/:id/agent-sessions/:sessionId/changes?after=<id>

/**
 * Line-based hunk of ONE operation. Line numbers are 1-BASED: `oldStart` = first line in the text before the operation,
 * `newStart` = first line in the text after it. `oldText`/`newText` = the replaced line blocks without context, lines joined by
 * "\n" ("" for pure insert / delete). Extras (always set by the server):
 *  - `oldLines`/`newLines`: line counts ("" can mean zero lines or one empty line),
 *  - `beforeContext`/`afterContext`: up to 2 unchanged lines directly above / below the hunk in the NEW text (`[]` at the file
 *    start / end). They locate pure deletions (no newText) and break ties. A hunk without context (undefined) whose newText is empty
 *    cannot be located.
 */
export interface AgentHunk {
  oldStart: number; oldText: string; newStart: number; newText: string;
  oldLines?: number; newLines?: number; beforeContext?: string[]; afterContext?: string[];
}
export interface AgentChange {
  id: number;           // monotonically increasing per project
  sessionId: string;    // the agent session's baseline version id
  at: number;
  actor: ClientIdentity; // the agent
  kind: "edit" | "create" | "delete" | "move" | "asset-put" | "asset-delete";
  path: string;
  fromPath?: string;    // move
  hunks?: AgentHunk[];  // edit
  content?: string;     // create: the new file's text; delete: the removed text (omitted above 1 MB, then truncated: true)
  truncated?: boolean;
  assetHash?: string; size?: number; // asset ops: the new (put) / removed (delete) blob
  /** Additive: asset-put that replaced an existing asset -> its previous hash (blob kept for undo); mime of the asset. */
  previousAssetHash?: string; mime?: string;
}
export interface AgentSessionSummary {
  sessionId: string;
  baselineVersionId: string; // == sessionId
  actor: ClientIdentity;
  startedAt: number;
  lastChangeAt: number | null;
  changeCount: number;
  /** kind: "create" | "delete" | "move" | "edit" | "asset" ; added/removed = lines (text) */
  files: { path: string; kind: "create" | "delete" | "move" | "edit" | "asset"; added: number; removed: number }[];
}

const hunkCount = (text: string, n: number | undefined) => (n ?? (text === "" ? 0 : text.split("\n").length));
const blockOf = (text: string, n: number | undefined) => (hunkCount(text, n) === 0 ? [] : text.split("\n"));

/** Score of the recorded context around lines [i, i+len) of `lines`: 2 per matching side, 1 when unknown, 0 on mismatch. */
function contextScore(lines: string[], i: number, len: number, h: AgentHunk): number {
  const side = (ctx: string[] | undefined, at: (k: number) => string | undefined, boundary: boolean) => {
    if (ctx === undefined) return 1;
    if (ctx.length === 0) return boundary ? 2 : 0;
    return ctx.every((c, k) => at(k) === c) ? 2 : 0;
  };
  const b = side(h.beforeContext, (k) => lines[i - h.beforeContext!.length + k], i === 0);
  const end = i + len;
  const a = side(h.afterContext, (k) => lines[end + k], end >= lines.length || (end === lines.length - 1 && lines[end] === ""));
  return b + a;
}

function find(lines: string[], block: string[], h: AgentHunk, expected: number): { index: number; ambiguous: boolean } | null {
  let best = -1, bestScore = -Infinity, ties = 0;
  const consider = (i: number, score: number) => {
    if (score > bestScore) { best = i; bestScore = score; ties = 0; } else if (score === bestScore) ties++;
  };
  if (block.length === 0) {
    for (let i = 0; i <= lines.length; i++) {
      const c = contextScore(lines, i, 0, h);
      if (c === 4) consider(i, -Math.abs(i - expected));
    }
  } else {
    for (let i = 0; i + block.length <= lines.length; i++) {
      let hit = true;
      for (let j = 0; j < block.length && hit; j++) if (lines[i + j] !== block[j]) hit = false;
      if (hit) consider(i, contextScore(lines, i, block.length, h) * 1e9 - Math.abs(i - expected));
    }
  }
  return best < 0 ? null : { index: best, ambiguous: ties > 0 };
}

const offsetOf = (lines: string[], i: number) => { let o = 0; for (let k = 0; k < i; k++) o += lines[k]!.length + 1; return o; };
const span = (lines: string[], i: number, len: number) => {
  const from = offsetOf(lines, i);
  return { from, to: len === 0 ? from : from + lines.slice(i, i + len).join("\n").length, line: i + 1 };
};

/**
 * Where the hunk's `newText` block is in `currentText` (exact line match, nearest to `hintLine ?? hunk.newStart`, context breaks
 * ties): `{from, to}` offsets and the 1-based start `line`. Pure deletions (empty newText) yield a zero-length range at the insertion
 * point, found via `beforeContext`/`afterContext`; null when not found (or when a pure deletion has no recorded context).
 */
export function locateHunk(currentText: string, hunk: AgentHunk, hintLine?: number): { from: number; to: number; line: number } | null {
  const block = blockOf(hunk.newText, hunk.newLines);
  if (block.length === 0 && hunk.beforeContext === undefined && hunk.afterContext === undefined) return null;
  const lines = currentText.split("\n");
  const f = find(lines, block, hunk, (hintLine ?? hunk.newStart) - 1);
  return f ? span(lines, f.index, block.length) : null;
}

export type RevertResult =
  | { ok: true; text: string; from: number; to: number; line: number }
  | { ok: false; reason: "changed" | "already-reverted" | "ambiguous" };

/**
 * Undo one hunk: locate its `newText` block in `currentText` (see locateHunk) and replace it with `oldText`. `from/to/line` are where
 * it applied in the ORIGINAL `currentText`. Reasons: "already-reverted" (the old state is already there and the new block is not),
 * "ambiguous" (several equally good matches), "changed" (someone edited inside the hunk, or it cannot be located).
 */
export function revertHunk(currentText: string, hunk: AgentHunk): RevertResult {
  const lines = currentText.split("\n");
  const want = blockOf(hunk.newText, hunk.newLines);
  const repl = blockOf(hunk.oldText, hunk.oldLines);
  const expected = hunk.newStart - 1;
  const f = want.length === 0 && hunk.beforeContext === undefined && hunk.afterContext === undefined ? null : find(lines, want, hunk, expected);
  if (!f) {
    // Old state already present at a matching place (a pure insertion whose context lines are adjacent again counts too).
    const old = repl.length || hunk.beforeContext !== undefined || hunk.afterContext !== undefined ? find(lines, repl, hunk, expected) : null;
    // One matching (or unknown) context side suffices, so a reworded neighbour line does not turn "already-reverted" into "changed".
    if (old && (repl.length === 0 || contextScore(lines, old.index, repl.length, hunk) >= 2)) return { ok: false, reason: "already-reverted" };
    return { ok: false, reason: "changed" };
  }
  if (f.ambiguous) return { ok: false, reason: "ambiguous" };
  const where = span(lines, f.index, want.length);
  const next = [...lines];
  next.splice(f.index, want.length, ...repl);
  return { ok: true, text: next.join("\n"), ...where };
}

/** Revert hunks given in the order they were applied (one file), last first. */
export function revertChanges(currentText: string, hunksInOrder: AgentHunk[]): {
  text: string; applied: AgentHunk[]; skipped: { hunk: AgentHunk; reason: "changed" | "already-reverted" | "ambiguous" }[];
} {
  let text = currentText;
  const applied: AgentHunk[] = [], skipped: { hunk: AgentHunk; reason: "changed" | "already-reverted" | "ambiguous" }[] = [];
  for (let i = hunksInOrder.length - 1; i >= 0; i--) {
    const h = hunksInOrder[i]!;
    const r = revertHunk(text, h);
    if (r.ok) { text = r.text; applied.unshift(h); } else skipped.unshift({ hunk: h, reason: r.reason });
  }
  return { text, applied, skipped };
}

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
