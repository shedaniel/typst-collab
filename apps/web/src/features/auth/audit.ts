import type { AuditEntryInfo } from "@typst-collab/shared";

/** The kinds the filter offers, grouped. Anything the server adds later still shows (as its raw name), it just has no entry here. */
export const AUDIT_GROUPS: { label: string; kinds: { id: string; label: string }[] }[] = [
  { label: "Sign-in", kinds: [
    { id: "login_ok", label: "Sign-ins" }, { id: "login_fail", label: "Failed sign-ins" }, { id: "login_blocked", label: "Blocked sign-ins" }, { id: "lockout", label: "Lockouts" },
    { id: "logout", label: "Sign-outs" }, { id: "password_change", label: "Password changes" }, { id: "password_reset", label: "Password resets" },
    { id: "session_revoke", label: "Sessions ended" }, { id: "session_revoke_admin", label: "Sessions ended by an admin" },
  ] },
  { label: "Accounts", kinds: [
    { id: "user_create", label: "Accounts created" }, { id: "user_update", label: "Accounts changed" }, { id: "user_delete", label: "Accounts deleted" }, { id: "profile_update", label: "Profiles changed" },
  ] },
  { label: "Sharing", kinds: [
    { id: "share_create", label: "Links created" }, { id: "share_update", label: "Links changed" }, { id: "share_revoke", label: "Links revoked" }, { id: "share_delete", label: "Links deleted" }, { id: "share_join", label: "Link joins" },
    { id: "member_set", label: "Members added or changed" }, { id: "member_remove", label: "Members removed" },
    { id: "invite_create", label: "Invites created" }, { id: "invite_used", label: "Invites used" }, { id: "invite_delete", label: "Invites deleted" },
  ] },
  { label: "Projects", kinds: [
    { id: "project_transfer", label: "Transfers" }, { id: "project_clone", label: "Copies" }, { id: "create", label: "Projects created" }, { id: "delete", label: "Projects deleted" },
    { id: "version_delete", label: "Versions deleted" }, { id: "version_prune", label: "Versions pruned" }, { id: "export_link", label: "Signed export links" },
  ] },
  { label: "Limits and settings", kinds: [
    { id: "settings_update", label: "Settings changed" }, { id: "limit_hits", label: "Limit refusals" }, { id: "usage_recompute", label: "Usage recounts" },
  ] },
  { label: "Agent tokens", kinds: [
    { id: "token_create", label: "Tokens created" }, { id: "token_revoke", label: "Tokens revoked" }, { id: "token_first_use", label: "Tokens first used" }, { id: "token_update", label: "Tokens changed" },
  ] },
];

export type AuditTone = "info" | "warn" | "danger";
export interface AuditText { text: string; tone: AuditTone }

const words = (kind: string) => kind.replace(/_/g, " ");
const str = (v: unknown) => (typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? String(v) : null);
const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const bytes = (n: unknown) => (typeof n === "number" ? `${Math.round(n / 1048576 * 10) / 10} MB` : null);

const SETTING_LABEL: Record<string, string> = {
  registration: "registration", usersCanInvite: "users can invite", guestEditLinks: "editor links without an account", guestExport: "guest export",
  defaultUserStorageMb: "default storage (MB)", defaultUserMaxProjects: "default projects per user", maxProjectMb: "project size (MB)", maxUploadMb: "upload size (MB)",
  maxFilesPerProject: "files per project", maxDocMb: "document size (MB)", maxCompilesPerUser: "compiles per user", maxLspPerUser: "editor sessions per user", maxWsPerIp: "connections per address",
};
const show = (v: unknown) => (v === 0 ? "unlimited" : v === true ? "on" : v === false ? "off" : v === null || v === undefined ? "default" : String(v));
const HIT_LABEL: Record<string, string> = { quota: "storage", project_count: "project count", project_size: "project size", file_limit: "file limit", doc_size: "document size", rate_limit_api: "rate limit", rate_limit_heavy: "heavy-request limit", ws_cap: "connection cap", lsp_cap: "editor-session cap", compile_cap: "compile cap" };

/** One readable sentence for an audit entry, for the log. The raw detail stays available in the expanded row. */
type AuditSubject = Pick<AuditEntryInfo, "kind" | "actor" | "target" | "detail" | "targetKind" | "targetUser" | "projectName" | "detailProjects">;

/** What an entry is about, by name when the server resolved it: a project's name, a user's name, else the raw target. */
/** A project name the event itself carried (the server resolves names live, so this is only set if it ever stores one). */
const detailName = (e: { detail?: Record<string, unknown> | null }) => { const v = e.detail?.projectName ?? e.detail?.name; return typeof v === "string" && v ? v : null; };

/** The Target row of an expanded entry: the readable name, then the id once (never the id twice). */
export function targetDetail(e: Pick<AuditEntryInfo, "target" | "targetKind" | "targetUser" | "projectName" | "detail">): { text: string; id: string | null } {
  if (!e.target) return { text: "", id: null };
  if (e.targetKind === "token") { const l = e.detail?.label; return { text: typeof l === "string" && l ? `“${l}”` : "", id: e.target }; }
  if (e.targetKind === "project") { const n = e.projectName ?? detailName(e); return { text: n ? `“${n}”` : "a deleted project", id: e.target }; }
  return { text: targetText(e), id: null };
}

export function targetText(e: Pick<AuditEntryInfo, "target" | "targetKind" | "targetUser" | "projectName"> & { detail?: Record<string, unknown> | null }): string {
  if (!e.target) return "";
  if (e.targetKind === "project") { const n = e.projectName ?? detailName(e); return n ? `“${n}”` : `a deleted project (${e.target})`; }
  if (e.targetKind === "user") return e.targetUser ? `${e.targetUser.displayName} (@${e.targetUser.username})` : `${e.target} (deleted)`;
  return e.target;
}

export function describeAudit(e: AuditSubject, nameOf: (id: string) => string | null = () => null): AuditText {
  const who = e.actor ? e.actor.displayName : "The server";
  const t = targetText(e);
  const proj = (id: unknown) => { const k = typeof id === "string" ? id : ""; const n = e.detailProjects?.[k]; return n ? `“${n}”` : k ? `a deleted project (${k})` : "a project"; };
  const d = e.detail ?? {};
  const info = (text: string): AuditText => ({ text, tone: "info" });
  switch (e.kind) {
    case "login_ok": return info(`${who} signed in`);
    case "login_fail": return { tone: "warn", text: `Failed sign-in for ${t || "an unknown name"}${str(d.reason) ? ` (${words(String(d.reason))})` : ""}` };
    case "login_blocked": return { tone: "warn", text: `Sign-in blocked for ${t || "an account"}` };
    case "lockout": return { tone: "danger", text: `${t || who} was locked out of signing in${typeof d.seconds === "number" ? ` for ${d.seconds} seconds` : ""}` };
    case "logout": return info(`${who} signed out`);
    case "logout_all": return info(`${who} signed out everywhere`);
    case "password_change": return info(`${who} changed their password`);
    case "password_change_fail": return { tone: "warn", text: `${who} failed to change their password` };
    case "password_reset": return info(`${who} reset the password of ${t}`);
    case "password_reset_cli": return info(`Password of ${t} reset from the command line`);
    case "profile_update": return info(`${who} changed their ${list(Object.keys(d).map((k) => (k === "displayName" ? "name" : k === "icon" ? "avatar" : k)))}`);
    case "session_revoke": return info(`${who} signed a device out`);
    case "session_revoke_admin": return info(`${who} signed out sessions of ${t}`);
    case "user_create": return info(`${who} created the account ${t}${str(d.via) ? ` (via ${d.via})` : ""}`);
    case "user_update": {
      const parts: string[] = [];
      if ("storageQuotaMb" in d) parts.push(`storage limit ${typeof d.storageQuotaMb === "number" && d.storageQuotaMb > 0 ? `${d.storageQuotaMb} MB` : show(d.storageQuotaMb)}`);
      if ("maxProjects" in d) parts.push(`project limit ${show(d.maxProjects)}`);
      for (const k of ["disabled", "role", "displayName"]) if (k in d) parts.push(`${k === "displayName" ? "name" : k} ${show(d[k])}`);
      return info(`${who} changed ${t}${parts.length ? `: ${list(parts)}` : ""}`);
    }
    case "user_delete": return { tone: "warn", text: `${who} deleted the account ${t}` };
    case "settings_update": {
      const parts = Object.entries(d).filter(([, v]) => v && typeof v === "object" && "to" in (v as object)).map(([k, v]) => `${SETTING_LABEL[k] ?? k} ${show((v as { from?: unknown }).from)} → ${show((v as { to?: unknown }).to)}`);
      return info(`${who} changed settings${parts.length ? `: ${parts.join("; ")}` : ""}`);
    }
    case "ai_check": return info(`${who} ran an AI check${typeof d.chars === "number" ? ` (${d.chars.toLocaleString("en-US")} characters)` : ""} on ${t}`);
    case "share_create": return info(`${who} created a share link${str(d.role) ? ` (${d.role})` : ""} for ${t}`);
    case "share_update": return info(`${who} changed a share link of ${t}`);
    case "share_revoke": return { tone: "warn", text: `${who} revoked a share link of ${t}` };
    case "share_delete": return info(`${who} deleted a share link of ${t}`);
    case "share_join": return info(`${str(d.name) ?? who} joined ${t} through a link${str(d.kind) ? ` as ${d.kind}` : ""}`);
    case "member_set": return info(`${who} gave ${str(d.username) ?? str(d.user) ?? "someone"} access to ${t}${str(d.role) ? ` as ${d.role}` : ""}`);
    case "member_remove": return info(`${who} removed ${str(d.username) ?? str(d.user) ?? "someone"} from ${t}`);
    case "invite_create": return info(`${who} created an invite${str(d.kind) === "admin" ? " for an administrator" : ""}`);
    case "invite_used": return info(`An invite was used to create ${t || "an account"}`);
    case "invite_delete": return info(`${who} deleted an invite`);
    case "project_transfer": return info(`${who} transferred ${t}${str(d.to) ? ` to ${nameOf(String(d.to)) ?? d.to}` : ""}${str(d.from) && nameOf(String(d.from)) ? ` from ${nameOf(String(d.from))}` : ""}`);
    case "project_clone": return info(`${who} copied ${t}`);
    case "create": return info(`${who} created ${t || "a project"}`);
    case "delete": return { tone: "warn", text: `${who} deleted ${t || "a project"}` };
    case "rename": return info(`${who} renamed ${t || "a project"}`);
    case "upload": return info(`${who} uploaded${t ? ` ${t}` : " a file"}${bytes(d.bytes) ? ` (${bytes(d.bytes)})` : ""}`);
    case "usage_recompute": return info(`${who} recounted storage${t ? ` of ${t}` : " of every project"}`);
    case "limit_hits": {
      const hits = Array.isArray(d.hits) ? (d.hits as { kind?: string; count?: number }[]) : [];
      const total = hits.reduce((n, h) => n + (h.count ?? 0), 0);
      return { tone: "warn", text: `${total || "Some"} request${total === 1 ? "" : "s"} refused by limits${hits.length ? `: ${list(hits.map((h) => `${HIT_LABEL[h.kind ?? ""] ?? h.kind} ×${h.count ?? 1}`))}` : ""}` };
    }
    case "version_delete": return info(`${who} deleted a version of ${t || "a project"}${typeof d.freedBytes === "number" && d.freedBytes > 0 ? `, freeing ${bytes(d.freedBytes)}` : ""}`);
    case "version_prune": return info(`${who} pruned old versions of ${t || "a project"}${typeof d.removed === "number" ? `: ${d.removed} removed` : ""}${typeof d.freedBytes === "number" && d.freedBytes > 0 ? `, freeing ${bytes(d.freedBytes)}` : ""}`);
    case "export_link": return info(`${who} made a signed ${str(d.purpose) === "png" ? "page image" : "PDF"} link for ${t || "a project"}${str(d.via) === "token" ? " through an agent token" : ""}`);
    case "token_create": return info(`${who} created an agent token${str(d.label) ? ` “${d.label}”` : ""}`);
    case "token_revoke": return { tone: "warn", text: `${who} revoked an agent token${str(d.label) ? ` “${d.label}”` : ""}` };
    case "token_first_use": return info(`The agent token${str(d.label) ? ` “${d.label}”` : ""} was used for the first time`);
    case "token_update": return info(`${who} changed an agent token`);
    case "bootstrap_admin": return info(`The administrator account ${t} was created`);
    case "adopt_projects": return info(`${typeof d.count === "number" ? d.count : "Existing"} projects were adopted by ${t || "the administrator"}`);
    default: return info(`${who}: ${words(e.kind)}${t ? ` ${t}` : ""}`);
  }
}

export type AuditRange = "all" | "1h" | "24h" | "7d" | "30d" | "custom";
export const AUDIT_RANGES: { id: AuditRange; label: string; ms: number | null }[] = [
  { id: "all", label: "All time", ms: null }, { id: "1h", label: "Last hour", ms: 3_600_000 }, { id: "24h", label: "Last 24 hours", ms: 86_400_000 },
  { id: "7d", label: "Last 7 days", ms: 7 * 86_400_000 }, { id: "30d", label: "Last 30 days", ms: 30 * 86_400_000 }, { id: "custom", label: "Custom range", ms: null },
];

/** The `since` (inclusive) and `until` (exclusive) the server filters by. Custom bounds come from `datetime-local` inputs (local time). */
export function rangeBounds(range: AuditRange, custom: { from: string; to: string }, now = Date.now()): { since?: number; until?: number } {
  if (range === "custom") {
    const f = custom.from ? new Date(custom.from).getTime() : NaN, t = custom.to ? new Date(custom.to).getTime() : NaN;
    return { ...(Number.isFinite(f) ? { since: f } : {}), ...(Number.isFinite(t) ? { until: t } : {}) };
  }
  const ms = AUDIT_RANGES.find((x) => x.id === range)?.ms;
  return ms ? { since: now - ms } : {};
}
