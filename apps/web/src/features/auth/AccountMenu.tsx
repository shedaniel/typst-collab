import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { LogOut, ShieldCheck, UserRound } from "lucide-react";
import { Avatar } from "~/ui/Avatar";
import { Popover } from "~/ui/Popover";
import { Tip } from "~/ui/Tooltip";
import { logout, useAuth } from "~/lib/auth";
import { formatIp } from "~/lib/ip";
import { useIdentity } from "~/lib/identity";
import { InstanceRoleChip } from "./RoleChip";
import { refreshUsage, useUsage } from "./usage";
import { UsageMeter } from "./UsageMeter";

/** The identity popover when signed in: who you are, your account, administration for admins, sign out. */
export function AccountMenu({ size = 28 }: { size?: number }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const user = useAuth((s) => s.me?.user);
  const showIps = useAuth((s) => s.config?.showIps ?? "everyone");
  const ip = useIdentity((s) => s.identity.ip);
  const usage = useUsage((s) => s.account);
  useEffect(() => { void refreshUsage(open); }, [open]);
  if (!user) return null;
  const id = { name: user.displayName, icon: user.icon, color: user.color };
  const close = () => setOpen(false);
  return (
    <>
      <Tip label={`Signed in as ${user.displayName}`}>
        <button ref={ref} type="button" className="identity-btn" aria-haspopup="dialog" aria-expanded={open} aria-label={`Account menu: ${user.displayName}`} onClick={() => setOpen((o) => !o)}>
          <Avatar identity={id} size={size} live />
        </button>
      </Tip>
      <Popover open={open} onClose={close} anchor={ref} placement="bottom-end" label="Your account" className="identity-pop">
        <div className="identity-pop__head">
          <Avatar identity={id} size={52} live />
          <div className="identity-pop__who">
            <div className="acctmenu__name">{user.displayName}</div>
            <div className="acctmenu__sub">@{user.username}</div>
            <div style={{ marginTop: 6 }}><InstanceRoleChip role={user.role} /></div>
          </div>
        </div>
        {showIps !== "none" && ip && <p className="identity-pop__note" style={{ marginTop: 0 }}>Connected from <span className="tnum">{formatIp(ip, true).text}</span></p>}
        {usage && usage.limitBytes !== null && (
          <Link to="/account#storage" onClick={close} className="acctmenu__usage" aria-label="Storage used">
            <UsageMeter used={usage.usedBytes} limit={usage.limitBytes} compact />
          </Link>
        )}
        <nav className="acctmenu__nav" aria-label="Account">
          <Link to="/account" onClick={close}><UserRound size={15} aria-hidden="true" />Account and sessions</Link>
          {user.role === "admin" && <Link to="/admin/users" onClick={close}><ShieldCheck size={15} aria-hidden="true" />Administration</Link>}
          <button type="button" onClick={() => void logout()}><LogOut size={15} aria-hidden="true" />Sign out</button>
        </nav>
      </Popover>
    </>
  );
}
