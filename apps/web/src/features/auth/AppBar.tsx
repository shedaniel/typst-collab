import { NavLink, Link } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { Wordmark } from "~/app/Logo";
import { isAdmin } from "~/lib/auth";

export const ADMIN_SECTIONS: { id: string; label: string; ready: boolean }[] = [
  { id: "users", label: "Users", ready: true },
  { id: "invites", label: "Invites", ready: true },
  { id: "projects", label: "Projects", ready: true },
  { id: "tokens", label: "Tokens", ready: true },
  { id: "settings", label: "Settings", ready: true },
  { id: "audit", label: "Audit log", ready: true },
];

/** Top bar of the account and admin pages. The admin sections are for admins only; the unbuilt ones are listed as coming soon. */
export function AppBar({ area }: { area: "account" | "admin" }) {
  return (
    <header className="acct__bar">
      <Link to="/" aria-label="Typst Collab home"><Wordmark /></Link>
      <nav className="acct__nav" aria-label={area === "admin" ? "Administration" : "Account"}>
        {area === "account" ? <NavLink to="/account" end>Account</NavLink> : ADMIN_SECTIONS.map((s) => s.ready
          ? <NavLink key={s.id} to={`/admin/${s.id}`}>{s.label}</NavLink>
          : <span key={s.id} aria-disabled="true" title="Coming soon">{s.label}<em className="acct__soon">soon</em></span>)}
        {area === "account" && isAdmin() && <NavLink to="/admin/users">Administration</NavLink>}
      </nav>
      <Link to="/" className="btn btn--sm" style={{ marginLeft: "auto" }}><ArrowLeft size={13} /> Projects</Link>
    </header>
  );
}
