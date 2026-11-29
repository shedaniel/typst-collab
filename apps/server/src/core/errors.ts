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
