import type { MenuItem } from "~/ui/Menu";

/** What a menu entry needs from the signed-in role. `edit`: change the project. `comment`: comment or suggest. */
export type Needs = "edit" | "comment" | "manage";
export interface MenuRights { canEdit: boolean; canComment: boolean; canManage: boolean }

export const VIEW_ONLY_HINT = "You have view-only access";

/**
 * Role-aware menus, in one place. An entry that `needs` a right the person lacks is hidden, or, when it is tagged `visible`
 * (discoverability helps), shown disabled with a hint. Separators and headings left with nothing to separate are dropped.
 */
export function gateMenu(items: MenuItem[], rights: MenuRights): MenuItem[] {
  const out: MenuItem[] = [];
  for (const it of items) {
    if ("id" in it && it.needs) {
      const ok = it.needs === "edit" ? rights.canEdit : it.needs === "manage" ? rights.canManage : rights.canComment;
      if (!ok) {
        if (!it.visible) continue;
        out.push({ ...it, disabled: true, hint: it.needs === "comment" ? "You cannot comment here" : it.needs === "manage" ? "Only the owner and project admins can do this" : VIEW_ONLY_HINT, onSelect: () => undefined });
        continue;
      }
    }
    out.push(it);
  }
  // tidy: no leading / trailing / doubled separators, no heading without entries after it
  const tidy: MenuItem[] = [];
  for (let i = 0; i < out.length; i++) {
    const it = out[i]!;
    if ("separator" in it) { if (tidy.length && !("separator" in tidy[tidy.length - 1]!)) tidy.push(it); continue; }
    if ("heading" in it) { const next = out[i + 1]; if (!next || "separator" in next || "heading" in next) continue; }
    tidy.push(it);
  }
  while (tidy.length && "separator" in tidy[tidy.length - 1]!) tidy.pop();
  return tidy;
}
