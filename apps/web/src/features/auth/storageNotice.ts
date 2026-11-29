import { create } from "zustand";
import type { ProjectQuotaLevel, QuotaLevel } from "@typst-collab/shared";
import { storageReason, type StorageReason } from "~/lib/limits";

/**
 * A dropped edit is "current" for this long after the last permission-denied message (the server repeats it every 5 s). The server
 * applies such an edit and reverts it in the same transaction (docs/AUTH.md, P3): the text vanishes from every editor, the sender's
 * included, so there is nothing to resync; the person is told, and can copy what they just typed (`typedStash`).
 */
export const DROPPED_TTL_MS = 20_000;
/** A refused upload keeps the notice for collaborators (who cannot read the owner's usage) this long. */
export const REFUSAL_TTL_MS = 30 * 60_000;

export interface NoticeState {
  /** The owner's level, read from `GET /api/projects/:id/usage` (only owners and admins may call it). */
  base: QuotaLevel | null;
  ownerName: string | null;
  /** The owner's level from `GET /api/projects/:id/access` (`quotaLevel`): what collaborators learn before anything is refused. null = not reported (no limit, or none mode). */
  ownerLevel: ProjectQuotaLevel["level"] | null;
  /** A quota refusal seen by this tab (collaborators learn about the owner's storage this way). */
  refusal: { level: "soft" | "hard"; at: number; ownerName: string | null; isOwner: boolean } | null;
  /** The server refused an edit on the websocket: it applied it and removed it again, so the text is gone from every editor. */
  dropped: { reason: StorageReason; at: number } | null;
}
export const emptyNotice: NoticeState = { base: null, ownerName: null, ownerLevel: null, refusal: null, dropped: null };

/** `quotaLevel` words to the levels the usage endpoint uses. */
export const levelOf = (l: ProjectQuotaLevel["level"]): QuotaLevel => (l === "over" ? "hard" : l === "full" ? "soft" : "ok");

export interface Banner {
  kind: "unsaved" | "hard" | "soft";
  title: string;
  text: string;
  /** Owners are pointed at their storage; everyone else at the owner / an administrator. */
  action: "storage" | null;
}

export interface Viewer { isOwner: boolean; isAdmin: boolean }

/**
 * The state machine of the project's storage banner: what to tell this person right now.
 * `unsaved` (an edit was refused, <= 20 s ago) beats `hard` (the owner is at or over 110 %) beats `soft` (full: uploads paused).
 */
export function bannerFor(s: NoticeState, now: number, v: Viewer): Banner | null {
  const owner = s.ownerName ? `The owner, ${s.ownerName},` : "The owner";
  if (s.dropped && now - s.dropped.at < DROPPED_TTL_MS) {
    const why = s.dropped.reason;
    const head = why === "quota-exceeded" ? "Not saved: storage limit" : why === "doc-too-large" ? "Not saved: text size limit" : why === "file-limit" ? "Not created: file limit" : "Not saved: project size limit";
    if (why === "file-limit") return { kind: "unsaved", title: head, action: null, text: "This project has reached its file limit, so the server removed the new file again. Delete files you no longer need, or continue in another project." };
    return {
      kind: "unsaved", title: head, action: v.isOwner ? "storage" : null,
      text: v.isOwner
        ? "The server removed what you just typed: storage is over its limit, so it keeps no added text. Free space, then type it again. Deleting text still works."
        : `The server removed what you just typed. ${why === "quota-exceeded" ? `${owner} has used all their storage: ask them to free space, or ask an administrator.` : "The project has reached its limit: ask the owner to make room."}`,
    };
  }
  if (v.isAdmin && !v.isOwner) return null; // administrators are not limited
  const refusal = s.refusal && now - s.refusal.at < REFUSAL_TTL_MS ? s.refusal : null;
  // an owner's own usage read is authoritative; a refusal only speaks when nothing has been read yet. Collaborators only have refusals.
  // (`ownerLevel`, from the access call, is what a collaborator knows before anything is refused; it wins over an older refusal)
  const eff: "soft" | "hard" | null = v.isOwner ? (s.base === "hard" ? "hard" : s.base === "soft" ? "soft" : s.base === null && refusal ? refusal.level : null)
    : s.ownerLevel !== null ? (s.ownerLevel === "over" ? "hard" : s.ownerLevel === "full" ? "soft" : null) : refusal?.level ?? null;
  if (!eff) return null;
  if (eff === "hard") {
    return v.isOwner
      ? { kind: "hard", action: "storage", title: "Your storage is over its limit", text: "Changes that add text are not being saved. Delete files you no longer need now; deleting text always works." }
      : { kind: "hard", action: null, title: "The owner of this project is over their storage limit", text: `Uploads are disabled and changes that add text are not being saved, because ${owner.replace(/^The/, "the")} has used more than their storage. Ask them to free space, or ask an administrator.` };
  }
  return v.isOwner
    ? { kind: "soft", action: "storage", title: "Your storage is full", text: "Uploads, imports, copies and new projects are paused. Text edits still save. Free space to continue." }
    : { kind: "soft", action: null, title: "The owner of this project is out of storage", text: `Uploads are disabled. Text edits still save. Ask ${s.ownerName ?? "the owner"} to free space, or ask an administrator.` };
}

interface Actions {
  setBase(level: QuotaLevel | null, ownerName?: string | null): void;
  /** Feed `quotaLevel` from the access call (absent = the owner has no limit). Owners and admins get their `base` from it too. */
  setQuota(q: ProjectQuotaLevel | undefined | null, isOwner: boolean): void;
  refused(code: string, details: unknown, now?: number): void;
  droppedBy(reason: string | null | undefined, now?: number): void;
  reset(): void;
}
export const useStorageNotice = create<NoticeState & Actions>((set) => ({
  ...emptyNotice,
  setBase: (level, ownerName) => set((s) => ({ base: level, ownerName: ownerName ?? s.ownerName, refusal: level === "ok" ? null : s.refusal })),
  setQuota: (q, isOwner) => set((s) => ({
    ownerLevel: q ? q.level : null,
    ownerName: q?.ownerName ?? s.ownerName,
    ...(isOwner ? { base: q ? levelOf(q.level) : "ok" } : {}),
    refusal: !q || q.level === "ok" || q.level === "warn" ? null : s.refusal,
  })),
  refused: (code, details, now = Date.now()) => {
    if (code !== "quota_exceeded") return;
    const d = (details ?? {}) as { level?: string; isOwner?: boolean; owner?: { displayName?: string } | null; what?: string };
    if (d.what === "projects") return; // the project-count limit is not about this project's storage
    set({ refusal: { level: d.level === "hard" ? "hard" : "soft", at: now, isOwner: d.isOwner !== false, ownerName: d.owner?.displayName ?? null }, ...(d.owner?.displayName ? { ownerName: d.owner.displayName } : {}) });
  },
  droppedBy: (reason, now = Date.now()) => { const r = storageReason(reason); if (r) set({ dropped: { reason: r, at: now } }); },
  reset: () => set({ ...emptyNotice }),
}));
