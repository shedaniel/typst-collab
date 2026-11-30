import type {
  AdminSettingsInfo, AdminTokenInfo, ApiTokenInfo, TokenScope, AccountUsage, AdminProjectRow, AuditEntryInfo, ProjectUsageInfo, AdminSettings, AdminUser, AuthSessionInfo, InviteInfo, InviteLookup, LinkRole, MemberRole, ProjectAccess, ProjectMembers, ProjectSummary,
  ShareLinkInfo, ShareResolveInfo, SharePreset, UserLookupResult,
} from "@typst-collab/shared";
import { apiJson, apiSend } from "~/lib/api";
import { publicRequest } from "~/lib/auth";
import type { TransferBody } from "./ownership-transfer";

/** What the Share dialog sends to create a link. `expires` is always explicit: leaving it out means seven days on the server. */
export interface NewShareLink { role: LinkRole; label?: string; requireAccount: boolean; allowClone: boolean; expires: SharePreset; maxUses?: number | null }
export type ShareLinkPatch = Partial<Pick<ShareLinkInfo, "label" | "role" | "requireAccount" | "allowClone" | "maxUses">> & { expires?: SharePreset; revoked?: true };
export interface NewInvite { kind?: "user" | "admin"; projectId?: string; projectRole?: MemberRole; note?: string; expires: Exclude<SharePreset, "never"> }

export const authApi = {
  sessions: () => apiJson<AuthSessionInfo[]>("/api/auth/sessions"),
  revokeSession: (id: string) => apiJson<{ ok: true; current: boolean }>(`/api/auth/sessions/${id}`, { method: "DELETE" }),
  access: (projectId: string) => apiJson<ProjectAccess>(`/api/projects/${projectId}/access`),
  authors: (projectId: string) => apiJson<{ authors: import("~/features/authorship/aliases").ServerAuthor[]; aliases: import("~/features/authorship/aliases").AuthorAlias[] }>(`/api/projects/${projectId}/authors`),
  setAuthorAlias: (projectId: string, fromId: string, to: import("~/features/authorship/aliases").AliasTo) => apiJson<unknown>(`/api/projects/${projectId}/authors/aliases`, apiSend("PUT", { fromId, to })),
  members: (projectId: string) => apiJson<ProjectMembers>(`/api/projects/${projectId}/members`),
  setMember: (projectId: string, who: { userId?: string; username?: string }, role: MemberRole) => apiJson<ProjectMembers>(`/api/projects/${projectId}/members`, apiSend("PUT", { ...who, role })),
  removeMember: (projectId: string, userId: string) => apiJson<ProjectMembers>(`/api/projects/${projectId}/members/${userId}`, { method: "DELETE" }),
  setMemberClone: (projectId: string, userId: string, role: MemberRole, allowClone: boolean) => apiJson<ProjectMembers>(`/api/projects/${projectId}/members`, apiSend("PUT", { userId, role, allowClone })),
  lookup: (q: string) => apiJson<UserLookupResult>(`/api/users/lookup?q=${encodeURIComponent(q)}`),
  shares: (projectId: string) => apiJson<ShareLinkInfo[]>(`/api/projects/${projectId}/shares`),
  createShare: (projectId: string, body: NewShareLink) => apiJson<{ link: ShareLinkInfo; token: string; url: string }>(`/api/projects/${projectId}/shares`, apiSend("POST", body)),
  updateShare: (projectId: string, linkId: string, patch: ShareLinkPatch) => apiJson<ShareLinkInfo>(`/api/projects/${projectId}/shares/${linkId}`, apiSend("PATCH", patch)),
  deleteShare: (projectId: string, linkId: string) => apiJson<{ ok: true; endedGuests: number }>(`/api/projects/${projectId}/shares/${linkId}`, { method: "DELETE" }),
  clone: (projectId: string, name?: string) => apiJson<ProjectSummary & { skipped?: string[] }>(`/api/projects/${projectId}/clone`, apiSend("POST", name ? { name } : {})),
};

/** The public entry points of share links and invites. They never feed the central 401/403 handler. */
export const publicApi = {
  resolveShare: (token: string) => publicRequest<ShareResolveInfo>("POST", "/api/shares/resolve", { token }),
  joinShare: (token: string, displayName?: string) => publicRequest<{ ok: true; kind: "user" | "guest"; projectId: string; role: LinkRole; name?: string }>("POST", `/api/shares/${encodeURIComponent(token)}/join`, displayName ? { displayName } : {}),
  invite: (token: string) => publicRequest<InviteLookup>("GET", `/api/invites/${encodeURIComponent(token)}`),
};

/** Edit and delete messages and threads over REST (the only way for roles that cannot write the Y.Doc, and the way that stays correct for everybody in accounts mode). */
export const commentApi = {
  editMessage: (projectId: string, threadId: string, messageId: string, text: string) => apiJson<unknown>(`/api/projects/${projectId}/threads/${threadId}/messages/${messageId}`, apiSend("PATCH", { text })),
  deleteMessage: (projectId: string, threadId: string, messageId: string) => apiJson<{ ok: true; threadDeleted: boolean; thread: unknown }>(`/api/projects/${projectId}/threads/${threadId}/messages/${messageId}`, { method: "DELETE" }),
  deleteThread: (projectId: string, threadId: string) => apiJson<{ ok: true }>(`/api/projects/${projectId}/threads/${threadId}`, { method: "DELETE" }),
};

export const usageApi = {
  account: () => apiJson<AccountUsage>("/api/account/usage"),
  project: (projectId: string) => apiJson<ProjectUsageInfo>(`/api/projects/${projectId}/usage`),
};

export type AdminProjectSort = "updated" | "size" | "files" | "name" | "owner" | "created";
export interface AuditQuery { limit?: number; before?: number | null; kind?: string; actor?: string; since?: number; until?: number }

export const adminApi = {
  projects: (q: { q?: string; sort?: AdminProjectSort; limit?: number; offset?: number }) => {
    const p = new URLSearchParams();
    if (q.q) p.set("q", q.q); if (q.sort) p.set("sort", q.sort); if (q.limit) p.set("limit", String(q.limit)); if (q.offset) p.set("offset", String(q.offset));
    return apiJson<{ projects: AdminProjectRow[]; total: number }>(`/api/admin/projects?${p}`);
  },
  audit: (q: AuditQuery) => {
    const p = new URLSearchParams();
    p.set("limit", String(q.limit ?? 100)); if (q.before) p.set("before", String(q.before)); if (q.kind) p.set("kind", q.kind); if (q.actor) p.set("actor", q.actor); if (q.since !== undefined) p.set("since", String(q.since)); if (q.until !== undefined) p.set("until", String(q.until));
    return apiJson<{ entries: AuditEntryInfo[]; nextBefore: number | null }>(`/api/admin/audit?${p}`);
  },
  recomputeUsage: (projectId?: string) => apiJson<{ ok: true; projectId?: string; scheduled?: number }>("/api/admin/usage/recompute", apiSend("POST", projectId ? { projectId } : {})),
  transferProject: (projectId: string, body: TransferBody) => apiJson<unknown>(`/api/projects/${projectId}/transfer`, apiSend("POST", body)),
  users: () => apiJson<AdminUser[]>("/api/admin/users"),
  createUser: (body: { username: string; displayName?: string; role?: "user" | "admin"; password?: string }) => apiJson<{ user: AdminUser; temporaryPassword?: string }>("/api/admin/users", apiSend("POST", body)),
  updateUser: (id: string, patch: { disabled?: boolean; role?: "user" | "admin"; displayName?: string; storageQuotaMb?: number | null; maxProjects?: number | null }) => apiJson<AdminUser>(`/api/admin/users/${id}`, apiSend("PATCH", patch)),
  resetPassword: (id: string) => apiJson<{ ok: true; temporaryPassword: string }>(`/api/admin/users/${id}/reset-password`, { method: "POST" }),
  sessions: (id: string) => apiJson<AuthSessionInfo[]>(`/api/admin/users/${id}/sessions`),
  revokeSession: (id: string, sid: string) => apiJson<{ ok: true }>(`/api/admin/users/${id}/sessions/${sid}`, { method: "DELETE" }),
  revokeAllSessions: (id: string) => apiJson<{ ok: true; revoked: number }>(`/api/admin/users/${id}/sessions`, { method: "DELETE" }),
  settings: () => apiJson<AdminSettingsInfo>("/api/admin/settings"),
  tokens: (user?: string) => apiJson<AdminTokenInfo[]>(`/api/admin/tokens${user ? `?user=${encodeURIComponent(user)}` : ""}`),
  revokeToken: (id: string) => apiJson<{ ok: true }>(`/api/admin/tokens/${id}`, { method: "DELETE" }),
  updateSettings: (patch: Partial<Omit<AdminSettings, "maxLinksPerProject">>) => apiJson<AdminSettingsInfo>("/api/admin/settings", apiSend("PATCH", patch)),
  deleteUser: (id: string, transferTo?: string) => apiJson<{ ok: true; transferredProjects: number }>(`/api/admin/users/${id}${transferTo ? `?transferTo=${encodeURIComponent(transferTo)}` : ""}`, { method: "DELETE" }),
};

/** Invites: admins see all, other accounts (when allowed) their own. */
export const inviteApi = {
  list: () => apiJson<InviteInfo[]>("/api/admin/invites"),
  create: (body: NewInvite) => apiJson<{ invite: InviteInfo; token: string; url: string }>("/api/admin/invites", apiSend("POST", body)),
  remove: (id: string) => apiJson<{ ok: true }>(`/api/admin/invites/${id}`, { method: "DELETE" }),
};

/** Agent tokens (`tcp_…`): authenticate only `/mcp`. The secret comes back once, from `create`. */
export interface NewToken { label: string; scope: TokenScope; projectId?: string | null; expiresInDays?: number | null }
export const tokenApi = {
  list: () => apiJson<ApiTokenInfo[]>("/api/account/tokens"),
  create: (body: NewToken) => apiJson<{ token: string; info: ApiTokenInfo }>("/api/account/tokens", apiSend("POST", body)),
  rename: (id: string, label: string) => apiJson<ApiTokenInfo>(`/api/account/tokens/${id}`, apiSend("PATCH", { label })),
  revoke: (id: string) => apiJson<{ ok: true }>(`/api/account/tokens/${id}`, { method: "DELETE" }),
};

/** Deleting saved versions frees space (owners and admins). `dryRun` reports what a prune would do without doing it. */
export interface PruneResult { removed: number; kept: number; skipped: number; freedBytes: number; blobsRemoved: number; dryRun: boolean }
export const versionApi = {
  remove: (projectId: string, versionId: string) => apiJson<{ ok: true; freedBytes: number; blobsRemoved: number }>(`/api/projects/${projectId}/versions/${versionId}`, { method: "DELETE" }),
  prune: (projectId: string, body: { keepLast: number; olderThanDays: number; dryRun?: boolean }) => apiJson<PruneResult>(`/api/projects/${projectId}/versions/prune`, apiSend("POST", body)),
};
