import type { AdminUser, AuthSessionInfo, MemberRole, ProjectAccess, ProjectMembers } from "@typst-collab/shared";
import { apiJson, apiSend } from "~/lib/api";

export const authApi = {
  sessions: () => apiJson<AuthSessionInfo[]>("/api/auth/sessions"),
  revokeSession: (id: string) => apiJson<{ ok: true; current: boolean }>(`/api/auth/sessions/${id}`, { method: "DELETE" }),
  access: (projectId: string) => apiJson<ProjectAccess>(`/api/projects/${projectId}/access`),
  members: (projectId: string) => apiJson<ProjectMembers>(`/api/projects/${projectId}/members`),
  setMember: (projectId: string, who: { userId?: string; username?: string }, role: MemberRole) => apiJson<ProjectMembers>(`/api/projects/${projectId}/members`, apiSend("PUT", { ...who, role })),
  removeMember: (projectId: string, userId: string) => apiJson<ProjectMembers>(`/api/projects/${projectId}/members/${userId}`, { method: "DELETE" }),
};

export const adminApi = {
  users: () => apiJson<AdminUser[]>("/api/admin/users"),
  createUser: (body: { username: string; displayName?: string; role?: "user" | "admin"; password?: string }) => apiJson<{ user: AdminUser; temporaryPassword?: string }>("/api/admin/users", apiSend("POST", body)),
  updateUser: (id: string, patch: { disabled?: boolean; role?: "user" | "admin"; displayName?: string }) => apiJson<AdminUser>(`/api/admin/users/${id}`, apiSend("PATCH", patch)),
  resetPassword: (id: string) => apiJson<{ ok: true; temporaryPassword: string }>(`/api/admin/users/${id}/reset-password`, { method: "POST" }),
  deleteUser: (id: string, transferTo?: string) => apiJson<{ ok: true; transferredProjects: number }>(`/api/admin/users/${id}${transferTo ? `?transferTo=${encodeURIComponent(transferTo)}` : ""}`, { method: "DELETE" }),
};
