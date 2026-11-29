/** Wire types shared by REST API, MCP and the web client. Timestamps are epoch milliseconds. */

export interface ProjectSummary {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  mainFile: string;
  /** number of text files + assets */
  fileCount: number;
  /** Who last edited (display only). */
  lastEditor?: ClientIdentity | null;
}

/** An asset (binary blob in S3, content-addressed by sha256 within the project). */
export interface AssetMeta {
  hash: string; // sha256 hex
  size: number;
  mime: string;
  updatedAt: number;
}

export type TreeEntryType = "file" | "asset" | "dir";
export interface TreeEntry {
  path: string;
  type: TreeEntryType;
  size?: number; // bytes (utf8 length for text files)
  mime?: string;
  updatedAt?: number;
  /** Assets only: the blob is gone from object storage (metadata still references it); re-upload to fix. */
  missing?: boolean;
}

export type VersionKind = "auto" | "manual" | "pre-restore" | "import" | "agent";
export interface VersionSummary {
  id: string;
  projectId: string;
  createdAt: number;
  label: string | null;
  kind: VersionKind;
  fileCount: number;
  assetCount: number;
  /** total utf8 bytes of text files */
  textBytes: number;
  author?: ClientIdentity | null;
}
export interface Version extends VersionSummary {
  files: Record<string, string>;
  assets: Record<string, AssetMeta>;
  mainFile: string;
}

export interface TemplateSummary {
  id: string;
  name: string;
  description: string;
  category: string;
  /** relative URL of a preview image if available */
  preview?: string;
}

export type DiagnosticSeverity = "error" | "warning";
export interface Diagnostic {
  file: string | null; // project-relative path, null if not file-specific
  line: number; // 1-based
  column: number; // 1-based
  endLine?: number;
  endColumn?: number;
  severity: DiagnosticSeverity;
  message: string;
  hints?: string[];
}
export interface CompileResult {
  ok: boolean;
  diagnostics: Diagnostic[];
  pageCount?: number;
  durationMs: number;
}

/** Identity of a browser session / agent. No accounts: assigned randomly, user-editable, stored in localStorage. */
export interface ClientIdentity {
  name: string; // e.g. "Swift Otter" – should be unique among current collaborators
  /** Avatar: a stable icon key from AVATAR_ICONS (rendered by the web app) */
  icon: string;
  color: string; // css color (hex)
  /** Remote address as seen by the server (X-Forwarded-For aware). Informational only. */
  ip?: string;
  kind?: "human" | "agent";
  /** Account id (`accounts` mode only; stamped by the server, never trust a client-supplied value). */
  userId?: string;
  /** Stable author id stamped by the server in accounts mode: `u:<userId>` or, for share-link guests, `g:<linkId>:<name>`. */
  authorId?: string;
  /** Share-link guest (no account). */
  guest?: boolean;
  /** Agents (kind "agent", accounts mode): the account the agent works for. */
  ownerId?: string;
  ownerName?: string;
  /** Guests only: id of the guest session that wrote this (non-secret). "Is this my comment?" for guests compares this, never the display name. */
  sessionId?: string;
}

/** GET /api/session response – server proposes a fresh random identity and reports caller IP. */
export interface SessionInfo {
  identity: ClientIdentity;
}

export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown };
}

/** Yjs awareness state shape used by the editor (y-websocket protocol). */
export interface AwarenessState {
  user: ClientIdentity;
  /** file currently open by this user – used to show "who's where" in the file tree */
  file?: string | null;
  cursor?: unknown; // y-codemirror.next managed
}
