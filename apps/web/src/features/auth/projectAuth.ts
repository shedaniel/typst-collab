import type { ProjectAuthFields, ProjectSummary } from "@typst-collab/shared";

/** Project JSON in accounts mode carries owner and role; in `none` mode those fields are absent. */
export type HomeProject = ProjectSummary & Partial<ProjectAuthFields>;

export type HomeTab = "mine" | "shared" | "all";

/** Which tab a project belongs to for the signed-in user. Admins see everything else under "All projects". */
export function tabOf(p: HomeProject, meId: string): "mine" | "shared" | "other" {
  if (p.ownerId === meId || p.role === "owner" && !p.viaAdmin) return "mine";
  if (p.viaAdmin) return "other";
  return "shared";
}

export function splitProjects(list: HomeProject[], meId: string) {
  const mine: HomeProject[] = [], shared: HomeProject[] = [], other: HomeProject[] = [];
  for (const p of list) (tabOf(p, meId) === "mine" ? mine : tabOf(p, meId) === "shared" ? shared : other).push(p);
  return { mine, shared, other };
}
