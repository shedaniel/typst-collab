import type { VersionSummary } from "@typst-collab/shared";
import { ApiError, errorMessage } from "~/lib/api";
import { formatBytes } from "~/lib/time";

export const AGENT_PROTECT_DAYS = 7;
export const FRESH_VERSION_MS = 60_000;

/** Why a version cannot be deleted right now (the server answers 409 `conflict`), in words. */
export function versionDeleteError(e: unknown, v?: Pick<VersionSummary, "kind" | "createdAt">, now = Date.now()): string {
  if (e instanceof ApiError && e.status === 409) {
    if (v?.kind === "agent" && now - v.createdAt < AGENT_PROTECT_DAYS * 86_400_000) return `This is an AI agent’s restore point. It is kept for ${AGENT_PROTECT_DAYS} days so you can undo what the agent did; after that it can be deleted.`;
    if (v && now - v.createdAt < FRESH_VERSION_MS) return "This version is less than a minute old: it is usually the restore point of what you just did. Try again in a minute.";
    return `This version is protected right now. ${e.message}`;
  }
  return errorMessage(e);
}

export interface PruneForm { keepLast: string; olderThanDays: string }
export const defaultPruneForm = (): PruneForm => ({ keepLast: "20", olderThanDays: "30" });

/** Parse the prune form: `keepLast` 0 to 1000 and `olderThanDays` 0 to 3650, whole numbers. */
export function parsePrune(f: PruneForm): { ok: true; keepLast: number; olderThanDays: number } | { ok: false; error: string } {
  const num = (raw: string, max: number, what: string): number | string => {
    const t = raw.trim();
    if (!/^\d+$/.test(t)) return `${what}: enter a whole number.`;
    const n = Number(t);
    return n > max ? `${what}: at most ${max.toLocaleString("en")}.` : n;
  };
  const k = num(f.keepLast, 1000, "Keep the newest"); if (typeof k === "string") return { ok: false, error: k };
  const d = num(f.olderThanDays, 3650, "Older than (days)"); if (typeof d === "string") return { ok: false, error: d };
  return { ok: true, keepLast: k, olderThanDays: d };
}

/** One sentence for a dry run or a finished prune. */
export function pruneSummary(r: { removed: number; kept: number; skipped: number; freedBytes: number; dryRun: boolean }): string {
  const n = (x: number, one: string, many: string) => `${x.toLocaleString("en")} ${x === 1 ? one : many}`;
  const head = r.dryRun ? `${n(r.removed, "version would be removed", "versions would be removed")}` : `Removed ${n(r.removed, "version", "versions")}`;
  const kept = `${r.kept.toLocaleString("en")} kept`;
  const skipped = r.skipped ? `, ${r.skipped.toLocaleString("en")} protected (very recent or an agent’s restore point)` : "";
  const freed = r.dryRun ? (r.removed ? ", freeing space that only these versions use is reported once it is done" : "") : r.freedBytes > 0 ? `, freed ${formatBytes(r.freedBytes)}` : ", nothing to free (the files are still in use)";
  return `${head}; ${kept}${skipped}${freed}.`;
}
