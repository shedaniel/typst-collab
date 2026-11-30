import { useCallback, useEffect, useState } from "react";
import { LogOut, MonitorSmartphone } from "lucide-react";
import type { AdminUser, AuthSessionInfo } from "@typst-collab/shared";
import { Dialog } from "~/ui/Dialog";
import { confirmDialog } from "~/ui/confirm";
import { toast } from "~/lib/toasts";
import { errorMessage } from "~/lib/api";
import { ipsVisible } from "~/lib/auth";
import { formatIp } from "~/lib/ip";
import { relativeTime } from "~/lib/time";
import { adminApi } from "./authApi";
import { describeUserAgent } from "./userAgent";

/** An administrator's view of one account's sign-ins, with the power to end them. */
export function UserSessionsDialog({ user, onClose, onChanged }: { user: AdminUser | null; onClose(): void; onChanged(): void }) {
  const [list, setList] = useState<AuthSessionInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => { if (user) adminApi.sessions(user.id).then((l) => { setList(l); setError(null); }, (e) => setError(errorMessage(e))); }, [user]);
  useEffect(() => { setList(null); setError(null); load(); }, [load]);
  const showIp = ipsVisible();
  const revoke = async (s: AuthSessionInfo) => {
    if (!user) return;
    try { await adminApi.revokeSession(user.id, s.id); toast.success("Session signed out"); load(); onChanged(); } catch (e) { toast.error("Couldn’t sign it out", errorMessage(e)); }
  };
  const revokeAll = async () => {
    if (!user) return;
    const ok = await confirmDialog({ title: `Sign ${user.username} out everywhere?`, message: "Every device they are signed in on is signed out at once, and their open projects close.", confirmLabel: "Sign out everywhere", danger: true });
    if (!ok) return;
    try { const r = await adminApi.revokeAllSessions(user.id); toast.success(`${r.revoked} ${r.revoked === 1 ? "session" : "sessions"} signed out`); load(); onChanged(); } catch (e) { toast.error("Couldn’t sign them out", errorMessage(e)); }
  };
  return (
    <Dialog open={!!user} onClose={onClose} title={`Sessions of ${user?.username ?? ""}`} width={560} description="Where this account is signed in. Ending a session closes its open projects."
      footer={<><button type="button" className="btn" onClick={onClose}>Done</button>{list && list.length > 0 && <button type="button" className="btn btn--danger" onClick={() => void revokeAll()}><LogOut size={14} />Sign out everywhere</button>}</>}>
      {error && <p className="field__error" role="alert">{error}</p>}
      {!list && !error && <p className="acct__note">Loading…</p>}
      {list && list.length === 0 && <p className="acct__note">Not signed in anywhere.</p>}
      <ul className="sess" style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {list?.map((s) => (
          <li key={s.id} className="sess__row">
            <div className="sess__main">
              <b title={s.userAgent ?? undefined}><MonitorSmartphone size={13} style={{ verticalAlign: "-2px", marginRight: 6 }} aria-hidden="true" />{describeUserAgent(s.userAgent)}</b>
              <small>{showIp && s.ip ? `${formatIp(s.ip).text} · ` : ""}active {relativeTime(s.lastSeenAt)}, signed in {relativeTime(s.createdAt)}</small>
            </div>
            <button type="button" className="btn btn--sm" onClick={() => void revoke(s)}>Sign out</button>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
