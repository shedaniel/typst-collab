import type { HomeTab } from "~/features/auth/projectAuth";

const projects = (n: number) => `${n} ${n === 1 ? "project" : "projects"}`;

export interface SubtitleInput { accounts: boolean; tab: HomeTab; total: number; mine: number; shared: number; admin: boolean }

/**
 * The line under "Projects". Without accounts everything is open to the network (and that is said); with accounts it describes the open
 * tab instead, because "open to everyone on this network" is not true there.
 */
export function homeSubtitle(i: SubtitleInput): string {
  if (!i.accounts) return i.total === 0 ? "No documents yet. Everything you create is open to everyone on this network." : `${i.total} ${i.total === 1 ? "document" : "documents"}, open to everyone on this network`;
  if (i.tab === "shared") return i.shared === 0 ? "Nothing has been shared with you yet" : `${projects(i.shared)} shared with you`;
  if (i.tab === "all") return i.total === 0 ? "No projects on this server yet" : `${projects(i.total)} on this server${i.mine ? `, ${i.mine} owned by you` : ""}`;
  return i.mine === 0 ? "No projects yet" : `${projects(i.mine)}, owned by you`;
}

/** What the empty "My projects" / "Projects" panel says under its quote. */
export function emptyProjectsText(accounts: boolean): string {
  return accounts
    ? "Start from a template or an empty document. It is private to you until you share it with people or send a link."
    : "Start from a template or an empty document. Everyone on your network can open it and type along, live.";
}

/**
 * The upgrade note is only true for an administrator who looks at projects that the default admin account ("admin") owns while they
 * are somebody else. On a fresh instance nobody else owns anything, so it never shows. Dismissal is remembered per person.
 */
export function showUpgradeNote(me: { id: string; role: string } | null | undefined, owners: Iterable<{ ownerId?: string | null; ownerName?: string | null }>): boolean {
  if (!me || me.role !== "admin" || upgradeNoteDismissed(me.id)) return false;
  for (const p of owners) if (p.ownerId && p.ownerId !== me.id && (p.ownerName ?? "").trim().toLowerCase() === "admin") return true;
  return false;
}
const noteKey = (userId: string) => `typst-collab:upgrade-note:${userId}`;
export function upgradeNoteDismissed(userId: string): boolean { try { return localStorage.getItem(noteKey(userId)) === "1"; } catch { return false; } }
export function dismissUpgradeNote(userId: string) { try { localStorage.setItem(noteKey(userId), "1"); } catch { /* shown again next time */ } }

export const UPGRADE_NOTE = "After upgrading from the pre-accounts version all projects belong to the default admin: select them and transfer them to yourself.";
