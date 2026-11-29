import type { MemberRole } from "@typst-collab/shared";
import { ApiError } from "~/lib/api";

export type EntryProblem = "not_found" | "revoked" | "expired" | "exhausted" | "setup" | "rate" | "network" | "other";

/** What went wrong with a share link, in words a visitor understands. A revoked and a never-existed link look alike on purpose only where the server says so. */
export function describeEntryError(e: unknown): { kind: EntryProblem; title: string; lead: string; retryAfter?: number } {
  if (e instanceof ApiError) {
    if (e.status === 0) return { kind: "network", title: "Can’t reach the server", lead: "Check your connection and try again." };
    if (e.status === 404) return { kind: "not_found", title: "This link doesn’t work", lead: "It may be mistyped, or the owner deleted it. Ask them for a new one." };
    if (e.status === 410) {
      const why = (e.details as { reason?: string } | undefined)?.reason;
      if (why === "expired") return { kind: "expired", title: "This link has expired", lead: "Links stop working after the time the owner chose. Ask them for a new one." };
      if (why === "exhausted") return { kind: "exhausted", title: "This link has been used up", lead: "It could only be used a limited number of times. Ask the owner for a new one." };
      return { kind: "revoked", title: "This link was turned off", lead: "The owner revoked it. Ask them for a new one." };
    }
    if (e.status === 403 && e.code === "setup_required") return { kind: "setup", title: "This server isn’t ready yet", lead: "An administrator has to sign in and finish setting it up first. Try again later." };
    if (e.status === 429) { const s = Number((e.details as { retryAfterSec?: number } | undefined)?.retryAfterSec) || 60; return { kind: "rate", title: "Too many tries", lead: `Wait a minute, then reload this page.`, retryAfter: s }; }
    if (e.status === 403 && e.code === "guest_edit_disabled") return { kind: "other", title: "Editing through links is switched off", lead: "An administrator turned off editor links that need no account. Sign in to join, or ask the owner for a comment or view link." };
  }
  return { kind: "other", title: "This link couldn’t be opened", lead: "Something went wrong. Reload the page, or ask the owner for a new link." };
}

/** What a visitor with this role gets, in a few words. */
export const ROLE_PROMISE: Record<MemberRole, string> = {
  viewer: "You can read this project and download it.",
  commenter: "You can read this project and leave comments and suggestions.",
  editor: "You can edit this project together with everyone else.",
};

export type EntryChoice = "needs-account" | "open" | "guest";
/** Which door the entry card shows: signed in = open (or copy), link wants an account = sign in first, otherwise join as a guest. */
export function entryChoice(info: { requireAccount: boolean; signedIn: boolean }): EntryChoice {
  if (info.signedIn) return "open";
  return info.requireAccount ? "needs-account" : "guest";
}
