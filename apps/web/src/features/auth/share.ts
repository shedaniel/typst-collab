import type { AuthConfigInfo, LinkRole, MemberRole, ProjectRole, ShareLinkInfo, SharePreset } from "@typst-collab/shared";
import { PROJECT_ROLE_LABEL } from "@typst-collab/shared";
import type { NewShareLink } from "./authApi";

/** Expiry presets of a share link, in the order the picker shows them. */
export const EXPIRY_OPTIONS: { id: SharePreset; label: string }[] = [
  { id: "1h", label: "1 hour" }, { id: "1d", label: "1 day" }, { id: "7d", label: "7 days" }, { id: "30d", label: "30 days" }, { id: "never", label: "Never" },
];
/** Invites cannot be open-ended. */
export const INVITE_EXPIRY_OPTIONS = EXPIRY_OPTIONS.filter((o) => o.id !== "never") as { id: Exclude<SharePreset, "never">; label: string }[];
export const DEFAULT_EXPIRY: SharePreset = "7d";

export const ROLE_OPTIONS: { id: MemberRole; label: string; hint: string }[] = [
  { id: "viewer", label: "Viewer", hint: "Reads and exports; cannot change anything." },
  { id: "commenter", label: "Commenter", hint: "Reads, comments and suggests; cannot edit the text." },
  { id: "editor", label: "Editor", hint: "Edits files together with everyone else." },
  { id: "manager", label: "Admin", hint: "Can manage sharing, but cannot delete or transfer the project." },
];
/** What a share link can grant: never the project Admin role. */
export const LINK_ROLE_OPTIONS = ROLE_OPTIONS.filter((o): o is typeof o & { id: LinkRole } => o.id !== "manager");
/** The People list says "Admin" for the project role `manager`; tooltips say "Project admin" so it is not mixed up with the site administrator. */
export const roleLabel = (r: ProjectRole) => PROJECT_ROLE_LABEL[r] ?? r;
export const PROJECT_ADMIN_TIP = "Project admin: can manage sharing, but cannot delete or transfer the project";

/**
 * Which roles the signed-in person may hand out to members. Owners, site administrators and project admins may grant every role
 * (a project admin may add other project admins, never an owner); somebody who cannot manage members grants none.
 */
export function grantableRoles(canManageMembers: boolean): typeof ROLE_OPTIONS { return canManageMembers ? ROLE_OPTIONS : []; }

export interface LinkForm { role: LinkRole; expires: SharePreset; label: string; requireAccount: boolean; allowClone: boolean; maxUses: string }
export const emptyLinkForm = (): LinkForm => ({ role: "viewer", expires: DEFAULT_EXPIRY, label: "", requireAccount: false, allowClone: false, maxUses: "" });

/** An editor link for anonymous guests is a risk the admin can switch off; an account-only editor link is always fine. */
export function editorAllowed(config: Pick<AuthConfigInfo, "guestEditLinks"> | null, requireAccount: boolean): boolean {
  return requireAccount || (config?.guestEditLinks ?? true);
}

/** Parse the optional use limit: empty means unlimited, anything else must be a whole number from 1 to 100000. */
export function parseMaxUses(raw: string): { ok: true; value: number | null } | { ok: false } {
  const t = raw.trim();
  if (!t) return { ok: true, value: null };
  if (!/^\d+$/.test(t)) return { ok: false };
  const n = Number(t);
  return n >= 1 && n <= 100000 ? { ok: true, value: n } : { ok: false };
}

/**
 * The request for a new link. The expiry is always sent explicitly: leaving it out means seven days on the server, and `never`
 * has to be asked for by name.
 */
export function buildNewLink(f: LinkForm): NewShareLink | null {
  const uses = parseMaxUses(f.maxUses);
  if (!uses.ok) return null;
  const label = f.label.trim();
  const body: NewShareLink = { role: f.role, expires: f.expires, requireAccount: f.requireAccount, allowClone: f.allowClone };
  if (label) body.label = label.slice(0, 80);
  if (uses.value !== null) body.maxUses = uses.value;
  return body;
}

const unit = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
/** A span of time as people say it: "3 days", "5 hours", "20 minutes". */
export function spanLabel(ms: number): string {
  const m = Math.max(1, Math.round(ms / 60_000));
  if (m < 60) return unit(m, "minute");
  const h = Math.round(m / 60);
  if (h < 48) return unit(h, "hour");
  const d = Math.round(h / 24);
  if (d < 60) return unit(d, "day");
  return unit(Math.round(d / 30), "month");
}

/** "Never expires", "Expires in 6 days", "Expired 2 hours ago". */
export function expiryLabel(link: Pick<ShareLinkInfo, "expiresAt" | "status" | "revokedAt">, now = Date.now()): string {
  if (link.status === "revoked") return link.revokedAt ? `Revoked ${spanLabel(now - link.revokedAt)} ago` : "Revoked";
  if (link.status === "exhausted") return "All uses taken";
  if (link.expiresAt === null) return "Never expires";
  return link.expiresAt > now ? `Expires in ${spanLabel(link.expiresAt - now)}` : `Expired ${spanLabel(now - link.expiresAt)} ago`;
}

export const STATUS_LABEL: Record<ShareLinkInfo["status"], string> = { active: "Active", expired: "Expired", revoked: "Revoked", exhausted: "Used up" };

/** "3 uses of 10 · 1 here now". */
export function usageLabel(link: Pick<ShareLinkInfo, "useCount" | "maxUses" | "activeGuests" | "status">): string {
  const base = link.maxUses ? `${link.useCount} of ${unit(link.maxUses, "use")}` : unit(link.useCount, "use");
  return link.status === "active" && link.activeGuests > 0 ? `${base} · ${link.activeGuests} here now` : base;
}

/** What a link lets a visitor do, in one line, for the list. */
export function linkAbilities(link: Pick<ShareLinkInfo, "role" | "requireAccount" | "allowClone">): string {
  const parts: string[] = [link.requireAccount ? "Sign-in required" : "No account needed"];
  if (link.allowClone) parts.push("can copy to own account");
  return parts.join(" · ");
}

/** Choose how a guest or member is called when we know nothing else. */
export const guestRoleLine = (role: LinkRole) => (role === "editor" ? "You can edit this project." : role === "commenter" ? "You can read and comment." : "You can read this project.");
