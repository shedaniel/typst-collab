/**
 * CONTRACT between server modules. `core` (db, S3, Yjs, REST) implements these; `compile`, `mcp`, `lsp` consume them.
 * Do not change signatures without updating docs/ARCHITECTURE.md and telling the other module owners.
 */
import type {
  ActivityEvent, AgentChange, AgentSessionSummary, AssetMeta, ClientIdentity, CommentThread, PdfExportOptions, PdfStandard, ProjectSummary, TemplateSummary, ThreadKind, TreeEntry,
  Version, VersionKind, VersionSummary,
} from "@typst-collab/shared";

export interface AppConfig {
  port: number;                 // PORT, default 3000
  dataDir: string;              // DATA_DIR, default ./data  (sqlite db, workspaces, package cache)
  publicUrl: string | null;     // PUBLIC_URL, e.g. http://typst.lan:3000 – used to render MCP connect snippets
  s3: { endpoint: string; region: string; bucket: string; accessKeyId: string; secretAccessKey: string; forcePathStyle: boolean };
  typstBin: string;             // TYPST_BIN, default "typst"
  tinymistBin: string;          // TINYMIST_BIN, default "tinymist"
  packageCacheDir: string;      // PACKAGE_CACHE_DIR, default <dataDir>/packages
  webDistDir: string | null;    // WEB_DIST_DIR – built SPA to serve (null in dev)
  fontDir: string | null;       // FONT_DIR – preloaded font pack (ttf/otf/ttc), passed to typst/tinymist as --font-path and served at /api/fonts/*; null = none
  runtime: import("./core/runtime-config").RuntimeConfig; // LSP_MAX_SESSIONS, COMPILE_QUEUE_*, WS_MAX_BUFFERED_MB, MAX_ZIP_MB (all auth modes)
  aiDetect: import("./aidetect/config").AiDetectConfig; // AI_DETECT, ZEROGPT_API_KEY, AI_DETECT_* limits (see aidetect/config.ts)
  auth: import("./auth/types").AuthConfig; // AUTH_MODE, ADMIN_*, REGISTRATION, ALLOWED_ORIGINS, COOKIE_SECURE, TRUST_PROXY, SHOW_IPS, ... (see auth/config.ts)
}

export type ChangeEvent =
  | { kind: "text"; path: string; origin: "client" | "server" | "restore" }
  | { kind: "asset"; path: string }
  | { kind: "tree" }   // create/rename/delete of files or dirs, mainFile change
  ;

/** A project's materialized on-disk copy, kept in sync with the live Y.Doc while leased. */
export interface WorkspaceLease {
  /** Absolute directory: text files + assets (incl. fonts/) laid out exactly as in the project. */
  dir: string;
  /** Resolves once every pending change has been written to disk. */
  flush(): Promise<void>;
  release(): void;
}

export interface TextEdit {
  /** Exact substring to find; must occur exactly once unless `replaceAll`. */
  oldText: string;
  newText: string;
  replaceAll?: boolean;
}

export interface ProjectStore {
  // ---- projects
  listProjects(): Promise<ProjectSummary[]>;
  getProject(id: string): Promise<ProjectSummary | null>;
  /** `ownerId`: account that owns the project (`accounts` mode; null/absent = ownerless, e.g. `none` mode). */
  createProject(input: { name: string; templateId?: string; creator?: ClientIdentity; ownerId?: string | null }): Promise<ProjectSummary>;
  renameProject(id: string, name: string): Promise<ProjectSummary>;
  deleteProject(id: string): Promise<void>;
  listTemplates(): TemplateSummary[];

  // ---- files (all go through the live Y.Doc so connected humans see changes instantly)
  tree(projectId: string): Promise<TreeEntry[]>;
  /** null if missing. Throws if path is an asset. */
  readText(projectId: string, path: string): Promise<string | null>;
  /** Create or replace. Applies a minimal diff to the Y.Text (preserves collaborators' cursors). */
  writeText(projectId: string, path: string, content: string, actor?: ClientIdentity): Promise<void>;
  /** Apply search/replace edits atomically; throws EditError if oldText not found / ambiguous. */
  editText(projectId: string, path: string, edits: TextEdit[], actor?: ClientIdentity): Promise<string>;
  createDir(projectId: string, path: string): Promise<void>;
  /** Works for files, assets and directories (moves children). Throws if destination exists. */
  move(projectId: string, from: string, to: string, actor?: ClientIdentity): Promise<void>;
  /** Files, assets or directories (recursive). */
  remove(projectId: string, path: string, actor?: ClientIdentity): Promise<void>;
  setMainFile(projectId: string, path: string): Promise<void>;
  readAll(projectId: string): Promise<{ mainFile: string; files: Record<string, string>; assets: Record<string, AssetMeta> }>;

  // ---- assets (binary, S3-backed, content-addressed)
  /** `opts.sha256`: the content hash when the caller already computed it while reading the data (trusted: only the server's own REST layer passes it). */
  putAsset(projectId: string, path: string, data: Uint8Array, mime?: string, actor?: ClientIdentity, opts?: { sha256?: string }): Promise<AssetMeta>;
  /** `range` (inclusive byte offsets) streams only that slice. */
  getAsset(projectId: string, path: string, range?: { start: number; end: number }): Promise<{ meta: AssetMeta; body: ReadableStream<Uint8Array>; } | null>;
  /** Paths of assets whose blob is missing from object storage (cached S3 listing; empty if storage is unreachable). */
  missingAssets?(projectId: string): Promise<string[]>;
  getAssetBytes(projectId: string, path: string): Promise<Uint8Array | null>;

  // ---- versions
  listVersions(projectId: string): Promise<VersionSummary[]>;
  getVersion(projectId: string, versionId: string): Promise<Version | null>;
  createVersion(projectId: string, input: { label?: string; kind?: VersionKind; author?: ClientIdentity }): Promise<VersionSummary>;
  restoreVersion(projectId: string, versionId: string, author?: ClientIdentity): Promise<void>;

  // ---- sync + subscriptions
  /** Lease the on-disk workspace (used by `typst` CLI and tinymist). */
  acquireWorkspace(projectId: string): Promise<WorkspaceLease>;
  /** Subscribe to changes (any origin). Returns unsubscribe. Keeps the doc loaded while subscribed. */
  subscribe(projectId: string, listener: (e: ChangeEvent) => void): Promise<() => void>;
  /**
   * Show a transient collaborator in the project's awareness (e.g. an MCP agent that just edited).
   * Entry disappears `ttlMs` after the last call. No-op if nobody is connected.
   */
  announcePresence(projectId: string, identity: ClientIdentity, opts?: { file?: string; ttlMs?: number }): void;

  // ---- comments / suggestions / pins (live Y.Doc "threads" map, see shared/collab.ts). Missing thread -> NotFoundError.
  /** Open threads (plus resolved ones with `includeResolved`), oldest first, with their current position. */
  listThreads(projectId: string, opts?: { file?: string; includeResolved?: boolean }): Promise<ThreadInfo[]>;
  /** Anchor [from,to) (UTF-16 offsets) of a text file. Pins are points (to = from). */
  createThread(projectId: string, input: { kind: ThreadKind; file: string; from: number; to: number; text?: string; replacement?: string }, actor: ClientIdentity): Promise<ThreadInfo>;
  replyThread(projectId: string, threadId: string, text: string, actor: ClientIdentity): Promise<ThreadInfo>;
  resolveThread(projectId: string, threadId: string, resolved: boolean, actor: ClientIdentity): Promise<ThreadInfo>;
  /** Apply an open suggestion (one transaction) and mark it accepted + resolved. ConflictError if it is no longer open / its anchor is gone. */
  acceptSuggestion(projectId: string, threadId: string, actor: ClientIdentity): Promise<ThreadInfo>;
  rejectSuggestion(projectId: string, threadId: string, actor: ClientIdentity): Promise<ThreadInfo>;
  /** Move a thread to [from,to) of `file` (messages, status, author kept; quote becomes the new text). Pins: to = from. */
  reanchorThread(projectId: string, threadId: string, input: { file: string; from: number; to: number }, actor: ClientIdentity): Promise<ThreadInfo>;

  // ---- line-based editing (atomic, one Y transaction each; ValidationError for bad ranges/positions)
  /**
   * Replace lines startLine..endLine (1-based, inclusive) with `newText` ("" deletes the lines entirely; one trailing "\n" of
   * newText is ignored). Optional guards compare the CURRENT first/last line (whitespace-trimmed) and throw ConflictError (409)
   * when they differ, so stale line numbers never clobber concurrent edits.
   */
  replaceLines(projectId: string, path: string, input: { startLine: number; endLine: number; newText: string; expectedFirstLine?: string; expectedLastLine?: string }, actor?: ClientIdentity): Promise<LineEditResult>;
  /** Insert text: line positions insert whole lines, afterQuote/beforeQuote insert at that exact character position. */
  insertText(projectId: string, path: string, input: LinePosition & { text: string }, actor?: ClientIdentity): Promise<LineEditResult>;
  /**
   * Cut lines startLine..endLine of `from` and insert them at `position` of `to` (same or other file; `to` is created when missing),
   * in one transaction, keeping blank-line tidiness (`separate`: ensure a blank line around the block). Threads anchored inside the
   * block are re-anchored to the moved text.
   */
  moveLines(projectId: string, input: { from: string; startLine: number; endLine: number; to: string; position: LinePosition; separate?: boolean }, actor?: ClientIdentity): Promise<MoveLinesResult>;

  // ---- activity feed (SQLite; edits aggregated per actor+file)
  /** Newest first; `before` = exclusive upper bound on `at` (pagination). limit 1..500, default 50. */
  listActivity(projectId: string, opts?: { limit?: number; before?: number }): Promise<ActivityEvent[]>;
  /** Live events (new ones, and aggregated edit events again with the same id whenever they are updated in place). */
  subscribeActivity(projectId: string, listener: (e: ActivityEvent) => void): () => void;

  // ---- agent change log (what agents themselves did; see shared/collab.ts AgentChange)
  /** Agent sessions (one per "Before <agent>" baseline version), newest first. */
  listAgentSessions(projectId: string): Promise<AgentSessionSummary[]>;
  /** Changes of a session in order (id > after). NotFoundError for an unknown session. */
  listAgentChanges(projectId: string, sessionId: string, opts?: { after?: number }): Promise<AgentChange[]>;
  /**
   * Revert recorded changes (all, or the given ids) of a session in one transaction, newest first, against the live text (human edits
   * elsewhere are kept; hunks that were edited since are skipped and reported). Reverted changes are removed from the log.
   */
  undoAgentChanges(projectId: string, sessionId: string, changeIds: number[] | "all", actor: ClientIdentity): Promise<AgentUndoResult>;
}

export interface AgentUndoResult {
  reverted: number[];
  /** Edits where only some hunks could be reverted (the rest stay in the log). */
  partial: { id: number; path: string; skipped: { newStart: number; reason: string }[] }[];
  conflicts: { id: number; path: string; kind: AgentChange["kind"]; reason: string }[];
}

/** A thread plus where its anchor currently is (null when the anchored text or file is gone). Lines are 1-based. */
export interface ThreadInfo extends CommentThread {
  range: { from: number; to: number; startLine: number; endLine: number; text: string } | null;
  /** The anchored text is gone (file deleted, or the text was deleted so the range collapsed). `anchor.quote` = last known quote. */
  orphaned: boolean;
}

/** Where to insert (exactly one field; `occurrence` picks among repeated quotes). Lines are 1-based; afterLine 0 = file start. */
export interface LinePosition {
  afterLine?: number;
  beforeLine?: number;
  atStart?: boolean;
  atEnd?: boolean;
  afterQuote?: string;
  beforeQuote?: string;
  occurrence?: number;
}
/** Resulting location of inserted/replaced text (lines in the file after the operation; endLine < startLine when lines were deleted). */
export interface LineEditResult { path: string; startLine: number; endLine: number; lineCount: number }
export interface MoveLinesResult {
  from: { path: string; startLine: number; endLine: number };
  to: LineEditResult;
  lines: number;
  createdTarget: boolean;
  /** Threads that were inside the moved block and now point at the moved text. */
  reanchored: { threadId: string; from: { file: string; line: number }; to: { file: string; line: number } }[];
  /** Threads that only partly overlapped the block (their anchor may now cover less text). */
  partial: string[];
}

/** Compiled-document index (labels, headings, references with page numbers), from a `typst query` probe. */
export interface DocumentIndex {
  pageCount: number;
  headings: { level: number; text: string; numbering: string | null; page: number; label: string | null; file?: string; line?: number }[];
  labels: {
    label: string; kind: string; numbering: string | null; page: number; text: string | null; count: number; file?: string; line?: number;
    refs: { page: number }[];
  }[];
  /** Source positions of `@label` references, per label. */
  refSources: Record<string, { file: string; line: number }[]>;
}

export interface CompileOptions {
  format: "pdf" | "png" | "svg";
  /** 1-based page numbers; default all (pdf ignores). */
  pages?: number[];
  ppi?: number; // png, default 144
  /** override entry file */
  main?: string;
  /** PDF only: standard / tagging / page ranges (validated against the installed typst, ValidationError otherwise). */
  pdf?: PdfExportOptions;
  /** Abort when the caller goes away: a queued job is dropped, a running one is killed unless another caller still waits for it (ClientClosedError). */
  signal?: AbortSignal;
}

/** GET /api/projects/:id/export-options – what the installed typst CLI supports. */
export interface ExportCapabilities {
  standards: PdfStandard[];
  supportsTags: boolean;
  supportsPages: boolean;
}
export type CompileOutput =
  | { result: import("@typst-collab/shared").CompileResult; files: undefined }
  | { result: import("@typst-collab/shared").CompileResult; files: { name: string; mime: string; data: Uint8Array }[] };

export interface CompileService {
  compile(projectId: string, opts: CompileOptions): Promise<CompileOutput>;
  /** Fast check: diagnostics only (no artifacts). */
  check(projectId: string, main?: string, signal?: AbortSignal): Promise<import("@typst-collab/shared").CompileResult>;
  /** Parsed from `typst compile --help` once per binary (cached). */
  exportCapabilities(): Promise<ExportCapabilities>;
  /** Labels, headings and references of the compiled document with page numbers (cached per content hash). ValidationError-like
   * failure when the document does not compile: `{ ok: false, result }`. */
  documentIndex(projectId: string, main?: string): Promise<{ ok: true; index: DocumentIndex } | { ok: false; result: import("@typst-collab/shared").CompileResult }>;
}

/** Everything modules get from the composition root (apps/server/src/index.ts). */
export interface AppContext {
  config: AppConfig;
  store: ProjectStore;
  compile: CompileService;
  /**
   * The caller identity used as `actor` for store writes. `none` mode: from request headers (X-Collab-Name/Icon/Color) + remote IP.
   * `accounts` mode: stamped from the signed-in account (the headers are ignored).
   */
  identityFromRequest(req: Request, server?: unknown): ClientIdentity;
  /** Accounts / authorization (docs/AUTH.md). Absent in hand-built test contexts = `AUTH_MODE=none` (use `authOf(ctx)`). */
  auth?: import("./auth/service").AuthService;
}

/** Each of these modules exports one function of this shape; composition root calls them. */
export type Mount = (app: import("hono").Hono, ctx: AppContext) => void | Promise<void>;
