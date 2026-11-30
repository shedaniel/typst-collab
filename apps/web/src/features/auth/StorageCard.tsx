import { useEffect } from "react";
import { Link } from "react-router-dom";
import { formatBytes } from "~/lib/time";
import { useUsage, refreshUsage } from "./usage";
import { UsageMeter } from "./UsageMeter";
import "./usage.css";

/** `/account`: how much of the storage limit the account uses, and which projects use it. */
export function StorageCard() {
  const { account: u, error } = useUsage();
  useEffect(() => { void refreshUsage(true); }, []);
  return (
    <section className="acct__card" id="storage" aria-labelledby="acct-storage">
      <h2 id="acct-storage">Storage</h2>
      {error && !u && <p className="field__error" role="alert">{error}</p>}
      {!u && !error && <p className="acct__note">Loading…</p>}
      {u && (
        <>
          <UsageMeter used={u.usedBytes} limit={u.limitBytes} inline />
          {u.byProject.length > 0 && (
            <ul className="ledger" aria-label="Storage by project">
              {u.byProject.slice(0, 8).map((p) => (
                <li key={p.id}><Link to={`/p/${p.id}`} className="ledger__name">{p.name}</Link><span className="ledger__lead" aria-hidden="true" /><b className="tnum ledger__facts">{formatBytes(p.bytes)}</b></li>
              ))}
            </ul>
          )}
          <p className="acct__note tnum">
            {u.projects.count} {u.projects.count === 1 ? "project" : "projects"}{u.projects.max ? ` of ${u.projects.max}` : ""}
            {u.limits.maxUploadBytes ? ` · uploads up to ${formatBytes(u.limits.maxUploadBytes)}` : ""}
          </p>
        </>
      )}
    </section>
  );
}
