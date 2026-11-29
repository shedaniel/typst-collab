import { ApiError } from "~/lib/api";
import { weakPasswordMessage } from "./SetupPage";
import { passwordProblem } from "./password";

/** Registered usernames are lower case: 3 to 32 of a-z, 0-9, dot, dash, underscore. (Admin-created ones may differ; those are not typed here.) */
export const USERNAME_RE = /^[a-z0-9._-]{3,32}$/;
export const normalizeUsername = (raw: string) => raw.trim().toLowerCase();

export function usernameProblem(raw: string): string | null {
  const u = normalizeUsername(raw);
  if (!u) return "Choose a username.";
  if (u.length < 3) return "Usernames have at least 3 characters.";
  if (u.length > 32) return "Usernames have at most 32 characters.";
  if (!USERNAME_RE.test(u)) return "Use letters, digits, dots, dashes or underscores only.";
  return null;
}

/** Everything a person can fix before asking the server (null = ready to send). */
export function registerProblem(f: { username: string; password: string; again: string }): string | null {
  return usernameProblem(f.username) ?? passwordProblem(f.password, f.again);
}

/** Words for a failed registration. */
export function registerErrorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "username_taken") return "That username is taken. Try another.";
    if (e.code === "weak_password") return weakPasswordMessage(e);
    if (e.status === 429) { const s = Number((e.details as { retryAfterSec?: number } | undefined)?.retryAfterSec) || 60; return `Too many registrations from here. Try again in ${s >= 120 ? `${Math.round(s / 60)} minutes` : "a minute"}.`; }
    if (e.code === "registration_closed") return "Registration is closed on this server.";
    if (e.code === "invite_invalid" || e.status === 410 || e.status === 404) return "This invite can’t be used any more. Ask for a new one.";
    if (e.status === 0) return e.message;
    if (e.status === 400) return "Those details aren’t accepted. Check the username and name.";
  }
  return e instanceof Error ? e.message : "Couldn’t create the account.";
}

/** Why an invite lookup came back invalid, in words. */
export function invalidInviteCopy(reason: "unknown" | "expired" | "used" | "closed" | "unavailable"): { title: string; lead: string } {
  switch (reason) {
    case "expired": return { title: "This invite has expired", lead: "Invites stop working after a while. Ask the person who sent it for a new one." };
    case "used": return { title: "This invite was already used", lead: "Each invite creates one account. Ask the person who sent it for a new one." };
    case "closed": return { title: "Registration is closed", lead: "This server isn’t taking new accounts right now. An administrator can create one for you." };
    case "unavailable": return { title: "This invite is no longer available", lead: "The person who made it can’t invite any more. Ask someone else, or an administrator." };
    default: return { title: "This invite doesn’t work", lead: "It may be mistyped. Check the address, or ask for a new invite." };
  }
}
