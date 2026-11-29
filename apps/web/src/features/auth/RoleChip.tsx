import { Crown, Eye, MessageSquare, Pencil, ShieldCheck, UserRound, Ban } from "lucide-react";
import type { InstanceRole, ProjectRole } from "@typst-collab/shared";

const PROJECT: Record<ProjectRole, { label: string; icon: typeof Eye }> = {
  owner: { label: "Owner", icon: Crown }, editor: { label: "Editor", icon: Pencil }, commenter: { label: "Commenter", icon: MessageSquare }, viewer: { label: "Viewer", icon: Eye },
};

/** A project role (owner, editor, commenter, viewer) as a small chip. */
export function ProjectRoleChip({ role, viaAdmin }: { role: ProjectRole; viaAdmin?: boolean }) {
  const r = PROJECT[role];
  return <span className={`rolechip rolechip--${role}`}><r.icon size={11} aria-hidden="true" />{viaAdmin ? "Admin" : r.label}</span>;
}

/** Instance role / status chip for the account screens. */
export function InstanceRoleChip({ role, disabled }: { role: InstanceRole; disabled?: boolean }) {
  if (disabled) return <span className="rolechip rolechip--disabled"><Ban size={11} aria-hidden="true" />Disabled</span>;
  return role === "admin" ? <span className="rolechip rolechip--admin"><ShieldCheck size={11} aria-hidden="true" />Admin</span> : <span className="rolechip rolechip--user"><UserRound size={11} aria-hidden="true" />User</span>;
}
