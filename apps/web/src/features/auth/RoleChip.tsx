import { Crown, Eye, MessageSquare, Pencil, ShieldCheck, UserCog, UserRound, Ban } from "lucide-react";
import type { InstanceRole, ProjectRole } from "@typst-collab/shared";

const PROJECT: Record<ProjectRole, { label: string; icon: typeof Eye }> = {
  owner: { label: "Owner", icon: Crown }, manager: { label: "Admin", icon: UserCog }, editor: { label: "Editor", icon: Pencil }, commenter: { label: "Commenter", icon: MessageSquare }, viewer: { label: "Viewer", icon: Eye },
};

/** A project role (owner, editor, commenter, viewer) as a small chip. */
export function ProjectRoleChip({ role, viaAdmin }: { role: ProjectRole; viaAdmin?: boolean }) {
  const r = PROJECT[role];
  // an instance administrator on somebody else's project: owner-level rights, by way of the site role
  if (viaAdmin) return <span className="rolechip rolechip--admin" title="You manage this project as a site administrator"><ShieldCheck size={11} aria-hidden="true" />Owner · admin</span>;
  return <span className={`rolechip rolechip--${role}`} title={role === "manager" ? "Project admin: can manage sharing, but cannot delete or transfer the project" : undefined}><r.icon size={11} aria-hidden="true" />{r.label}</span>;
}

/** Instance role / status chip for the account screens. */
export function InstanceRoleChip({ role, disabled }: { role: InstanceRole; disabled?: boolean }) {
  if (disabled) return <span className="rolechip rolechip--disabled"><Ban size={11} aria-hidden="true" />Disabled</span>;
  return role === "admin" ? <span className="rolechip rolechip--admin"><ShieldCheck size={11} aria-hidden="true" />Admin</span> : <span className="rolechip rolechip--user"><UserRound size={11} aria-hidden="true" />User</span>;
}
