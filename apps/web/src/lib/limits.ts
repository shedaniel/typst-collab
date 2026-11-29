import { formatBytes } from "./time";

/** Error codes the server uses for quotas, size limits and rate limits (docs/AUTH.md §17, P3). */
export const QUOTA_CODES = ["quota_exceeded", "upload_too_large", "file_limit", "project_size_limit", "doc_too_large"] as const;
export const RATE_CODES = ["rate_limited", "rate_limited_heavy", "too_many_compiles", "too_many_lsp", "busy"] as const;
export type QuotaCode = (typeof QUOTA_CODES)[number];
export type RateCode = (typeof RATE_CODES)[number];

export const isQuotaCode = (c: string): c is QuotaCode => (QUOTA_CODES as readonly string[]).includes(c);
export const isRateCode = (c: string): c is RateCode => (RATE_CODES as readonly string[]).includes(c);

interface Details {
  level?: "soft" | "hard"; usedBytes?: number; limitBytes?: number; owner?: { id?: string; displayName?: string } | null; isOwner?: boolean;
  what?: string; projects?: number; maxProjects?: number; limit?: number; count?: number; retryAfterSec?: number;
}
const d = (x: unknown): Details => (x && typeof x === "object" ? (x as Details) : {});
const num = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const bytes = (n: unknown) => (num(n) ? formatBytes(n) : null);

/** "1 file" / "500 files". */
const files = (n: number) => `${n.toLocaleString("en")} ${n === 1 ? "file" : "files"}`;

/** The seconds to wait, from `details.retryAfterSec` (or the `Retry-After` header the caller already folded into it). */
export function retryAfterSec(details: unknown): number | null {
  const s = d(details).retryAfterSec;
  return num(s) && s > 0 ? Math.min(Math.ceil(s), 3600) : null;
}

/** "5 seconds", "1 minute", "3 minutes". */
export function waitLabel(sec: number): string {
  if (sec < 90) return `${Math.max(1, Math.round(sec))} ${Math.round(sec) === 1 ? "second" : "seconds"}`;
  const m = Math.round(sec / 60);
  return `${m} ${m === 1 ? "minute" : "minutes"}`;
}

/**
 * Words for a refused request, or null when the code is not a limit (the caller keeps the server's message). Written for the
 * person who hit it: a collaborator is told it is the OWNER who is out of space, an owner is told what to do about it.
 */
export function limitMessage(code: string, details?: unknown): string | null {
  const x = d(details);
  switch (code) {
    case "quota_exceeded": {
      if (x.what === "projects") {
        return `You have reached your limit of ${x.maxProjects ?? x.projects ?? "your"} projects. Delete a project you no longer need, or ask an administrator to raise the limit.`;
      }
      const used = bytes(x.usedBytes), limit = bytes(x.limitBytes);
      const amount = used && limit ? ` (${used} of ${limit})` : "";
      if (x.isOwner === false) {
        const who = x.owner?.displayName ? `The owner, ${x.owner.displayName},` : "The owner";
        return `${who} has used all their storage${amount}. Ask them to free space, or ask an administrator.`;
      }
      return x.level === "hard"
        ? `Your storage is over its limit${amount}, so changes that add text are not saved. Delete files you no longer need now, or ask an administrator for more space.`
        : `You have used all your storage${amount}. Delete files you no longer need to make room, or ask an administrator for more space.`;
    }
    case "upload_too_large": return num(x.limitBytes) ? `That file is larger than the ${formatBytes(x.limitBytes)} allowed for one upload here.` : "That file is larger than the upload limit.";
    case "file_limit": {
      const lim = num(x.limit) ? `${x.limit.toLocaleString("en")} file limit` : "file limit";
      return `This project has reached the ${lim}${num(x.count) ? ` (it has ${files(x.count)})` : ""}. Delete files you don’t need, or continue in another project.`;
    }
    case "project_size_limit": return `This project has reached its size limit${num(x.limitBytes) ? ` of ${formatBytes(x.limitBytes)}` : ""}. Delete files you no longer need to make room.`;
    case "doc_too_large": return `The text of this project has reached its limit${num(x.limitBytes) ? ` of ${formatBytes(x.limitBytes)}` : ""}. Delete some text before adding more.`;
    case "rate_limited":
    case "rate_limited_heavy": { const s = retryAfterSec(details); return `Too many requests${code === "rate_limited_heavy" ? " for something this heavy" : ""}. ${s ? `Try again in ${waitLabel(s)}.` : "Wait a moment and try again."}`; }
    case "too_many_compiles": return "Too many compiles are running for your account. Wait a moment and try again.";
    case "busy": { const s = retryAfterSec(details); return `The server is busy compiling right now. ${s ? `Try again in ${waitLabel(s)}.` : "Try again in a few seconds."}`; }
    case "too_many_lsp": return "Too many editor sessions: close a tab.";
    default: return null;
  }
}

/** The Yjs permission-denied reasons that mean "the server dropped an edit because of a limit". */
export type StorageReason = "quota-exceeded" | "doc-too-large" | "project-size-limit" | "file-limit";
export const storageReason = (r: string | null | undefined): StorageReason | null => (r === "quota-exceeded" || r === "doc-too-large" || r === "project-size-limit" || r === "file-limit" ? r : null);

export const STORAGE_REASON_TEXT: Record<StorageReason, string> = {
  "quota-exceeded": "Not saved: storage limit",
  "doc-too-large": "Not saved: the project’s text is at its size limit",
  "project-size-limit": "Not saved: the project is at its size limit",
  "file-limit": "Not created: the project is at its file limit",
};
