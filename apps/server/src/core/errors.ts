/** Domain errors thrown by the core. The REST layer maps them to HTTP statuses; MCP/others can match on `code`. */
export class AppError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: unknown) {
    super(message);
    this.name = new.target.name;
  }
}
export class NotFoundError extends AppError {
  constructor(message = "Not found") { super(404, "not_found", message); }
}
export class ValidationError extends AppError {
  constructor(message: string, details?: unknown) { super(400, "invalid_request", message, details); }
}
export class ConflictError extends AppError {
  constructor(message: string) { super(409, "conflict", message); }
}
export class TooLargeError extends AppError {
  constructor(message: string) { super(413, "payload_too_large", message); }
}
/** Asset metadata exists but its blob is gone from object storage (e.g. the bucket was wiped). */
export class AssetBlobMissingError extends AppError {
  constructor() { super(404, "asset_blob_missing", "Asset content is missing from storage; re-upload it."); }
}
/** `editText` failure: oldText missing or ambiguous. */
export class EditError extends AppError {
  constructor(message: string) { super(422, "edit_failed", message); }
}
export class UpstreamError extends AppError {
  constructor(message: string) { super(502, "upstream_unavailable", message); }
}

/** The project owner's storage is used up (413 `quota_exceeded`; `details`: { level: "soft"|"hard", used, limit, owner: {id, displayName}, isOwner }). */
export class QuotaError extends AppError {
  constructor(message: string, details: Record<string, unknown>) { super(413, "quota_exceeded", message, details); }
}
export class UploadTooLargeError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) { super(413, "upload_too_large", message, details); }
}
export class FileLimitError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) { super(413, "file_limit", message, details); }
}
export class ProjectSizeError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) { super(413, "project_size_limit", message, details); }
}
export class DocTooLargeError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) { super(413, "doc_too_large", message, details); }
}
/** 429 with `Retry-After` (set by the error handler from `details.retryAfterSec`). */
export class RateLimitedError extends AppError {
  constructor(message: string, retryAfterSec: number, code = "rate_limited", details: Record<string, unknown> = {}) { super(429, code, message, { ...details, retryAfterSec }); }
}

/** The caller went away (client disconnected / request aborted) before its job was done. Nobody reads the response; 499 is nginx's code for it. */
export class ClientClosedError extends AppError {
  constructor() { super(499, "client_closed", "Client closed the request"); }
}
