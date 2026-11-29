import { useRef, useState } from "react";
import { Copy, LogIn, LogOut, UserRound } from "lucide-react";
import type { MemberRole } from "@typst-collab/shared";
import { Avatar } from "~/ui/Avatar";
import { Popover } from "~/ui/Popover";
import { Tip } from "~/ui/Tooltip";
import { toast } from "~/lib/toasts";
import { loginUrl, logout, shareTokenFor, useAuth } from "~/lib/auth";
import { ProfileEditor } from "./ProfileEditor";
import { ProjectRoleChip } from "./RoleChip";
import { guestRoleLine } from "./share";

/** Where a guest goes to come back through their link as an account (`copy` makes the entry page copy the project afterwards). */
export function guestAccountUrl(projectId: string, copy: boolean): string | null {
  const token = shareTokenFor(projectId);
  if (!token) return null;
  return loginUrl(`/s/${encodeURIComponent(token)}${copy ? "?copy=1" : ""}`);
}

/** "Guest" in the header: you came in through a link, not an account. */
export function GuestBadge() {
  const guest = useAuth((s) => s.guest);
  if (!guest) return null;
  return (
    <Tip label="You’re a guest" desc="You joined with a link. Collaborators see the name you chose." side="bottom">
      <span className="guestchip" role="status"><UserRound size={12} aria-hidden="true" />Guest</span>
    </Tip>
  );
}

/** The identity popover of a guest: name, avatar and colour (presets), what the link allows, and the ways to get an account. */
export function GuestMenu({ size = 28, takenNames = [] }: { size?: number; takenNames?: string[] }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const guest = useAuth((s) => s.guest);
  if (!guest) return null;
  const id = { name: guest.name, icon: guest.icon, color: guest.color };
  const close = () => setOpen(false);
  const toAccount = (copy: boolean) => {
    const url = guestAccountUrl(guest.project.id, copy);
    if (!url) { toast.info("Open the link again", "Use the original share link to sign in and keep this project."); return; }
    location.assign(url);
  };
  return (
    <>
      <Tip label={`You are ${guest.name} (guest)`}>
        <button ref={ref} type="button" className="identity-btn" aria-haspopup="dialog" aria-expanded={open} aria-label={`Guest profile: ${guest.name}`} onClick={() => setOpen((o) => !o)}>
          <Avatar identity={id} size={size} live />
        </button>
      </Tip>
      <Popover open={open} onClose={close} anchor={ref} placement="bottom-end" label="Your guest profile" className="identity-pop">
        <ProfileEditor name={guest.name} icon={guest.icon} color={guest.color} takenNames={takenNames} />
        <div className="guestmenu__role">
          <span className="guestchip"><UserRound size={12} aria-hidden="true" />Guest</span>
          <ProjectRoleChip role={guest.role as MemberRole} />
        </div>
        <p className="identity-pop__note">{guestRoleLine(guest.role)} You joined with a link, so there is no account behind this name. Collaborators see it next to your cursor.</p>
        <div className="guestmenu__sep" />
        <nav className="acctmenu__nav" aria-label="Guest">
          {guest.allowClone && <button type="button" onClick={() => toAccount(true)}><Copy size={15} aria-hidden="true" />Copy to my account</button>}
          <button type="button" onClick={() => toAccount(false)}><LogIn size={15} aria-hidden="true" />Sign in</button>
          <button type="button" onClick={() => void logout()}><LogOut size={15} aria-hidden="true" />Leave</button>
        </nav>
      </Popover>
    </>
  );
}
