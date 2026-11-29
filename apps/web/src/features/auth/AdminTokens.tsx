import { useCallback, useEffect, useState } from "react";
import type { AdminTokenInfo } from "@typst-collab/shared";
import { confirmDialog } from "~/ui/confirm";
import { toast } from "~/lib/toasts";
import { errorMessage } from "~/lib/api";
import { ipsVisible } from "~/lib/auth";
import { formatIp } from "~/lib/ip";
import { absoluteTime, relativeTime } from "~/lib/time";
import { adminApi } from "./authApi";
import { SCOPE_TEXT, tokenLine } from "./tokens";

/** `/admin/tokens`: every agent token on the server, with its owner, what it may do, where it was last used, and a revoke. */
export function AdminTokensPanel() {
  const [list, setList] = useState<AdminTokenInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [who, setWho] = useState(""); const [term, setTerm] = useState("");
  useEffect(() => { const t = window.setTimeout(() => setTerm(who.trim()), 300); return () => window.clearTimeout(t); }, [who]);
  const load = useCallback(() => { adminApi.tokens(term || undefined).then((l) => { setList(l); setError(null); }, (e) => setError(errorMessage(e))); }, [term]);
  useEffect(load, [load]);
  const showIp = ipsVisible();
  const revoke = async (t: AdminTokenInfo) => {
    const ok = await confirmDialog({ title: `Revoke “${t.label}”?`, message: `${t.displayName}’s agent token stops working at once: its next request is refused. This can’t be undone.`, confirmLabel: "Revoke token", danger: true });
    if (!ok) return;
    try { await adminApi.revokeToken(t.id); toast.success("Token revoked"); load(); } catch (e) { toast.error("Couldn’t revoke the token", errorMessage(e)); }
  };
  return (
    <div className="acct__col" style={{ maxWidth: 1100 }}>
      <h1 className="acct__h">Agent tokens</h1>
      <div className="adm__tools">
        <input className="input adm__search" type="search" placeholder="Owner (username or id)" aria-label="Owner" value={who} onChange={(e) => setWho(e.target.value)} />
        <span className="acct__note tnum" style={{ marginLeft: "auto" }}>{list ? `${list.filter((t) => t.status === "active").length} active of ${list.length}` : ""}</span>
      </div>
      {error && <p className="field__error" role="alert">{error}</p>}
      <div className="adm__wrap">
        <table className="adm__table">
          <thead><tr><th scope="col">Token</th><th scope="col">Owner</th><th scope="col">Scope</th><th scope="col">Project</th><th scope="col">Last used</th><th scope="col">Status</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {!list && !error && <tr><td colSpan={7} className="acct__note">Loading…</td></tr>}
            {list && list.length === 0 && <tr><td colSpan={7} className="acct__note">{term ? `No tokens for “${term}”.` : "No tokens yet."}</td></tr>}
            {list?.map((t) => (
              <tr key={t.id} className={t.status === "active" ? "" : "is-off"}>
                <td><div className="adm__user"><div style={{ minWidth: 0 }}><b>{t.label}</b><small title={absoluteTime(t.createdAt)}>created {relativeTime(t.createdAt)}{t.expiresAt ? `, ${t.status === "expired" ? "expired" : "expires"} ${relativeTime(t.expiresAt)}` : ""}</small></div></div></td>
                <td><div style={{ minWidth: 0 }}><b className="prj__name">{t.displayName}</b><small className="prj__id">@{t.username}</small></div></td>
                <td><span className={`rolechip rolechip--${t.scope === "write" ? "editor" : "viewer"}`}>{SCOPE_TEXT[t.scope].label}</span></td>
                <td>{t.projectName ?? (t.projectId ? <span className="acct__note">a deleted project</span> : <span className="acct__note">All projects</span>)}</td>
                <td title={t.lastUsedAt ? absoluteTime(t.lastUsedAt) : undefined}>{t.lastUsedAt ? relativeTime(t.lastUsedAt) : "Never"}{showIp && t.lastUsedIp ? <small className="prj__id">{formatIp(t.lastUsedIp).text}</small> : null}</td>
                <td>{t.status === "active" ? <span className="rolechip rolechip--editor">Active</span> : <span className={`rolechip rolechip--${t.status === "expired" ? "commenter" : "disabled"}`} title={tokenLine(t)}>{t.status === "expired" ? "Expired" : "Revoked"}</span>}</td>
                <td style={{ textAlign: "right" }}>{t.status === "active" && <button type="button" className="btn btn--sm" onClick={() => void revoke(t)}>Revoke</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
