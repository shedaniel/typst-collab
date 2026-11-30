import { useEffect, useMemo, useState } from "react";
import type { UserRef } from "@typst-collab/shared";
import { Dialog } from "~/ui/Dialog";
import { Avatar } from "~/ui/Avatar";
import { toast } from "~/lib/toasts";
import { errorMessage } from "~/lib/api";
import { isAccounts, useAuth } from "~/lib/auth";
import { authApi } from "~/features/auth/authApi";
import { UserPicker } from "~/features/auth/UserPicker";
import { useSession } from "~/features/collab/hooks";
import { authorResolver } from "~/features/authorship/attribution";
import { permanentUsers } from "~/features/authorship/registry";
import { aliasMap, buildAuthorRows, mergePlan, refreshAuthorAliases, sameNameGroups, useAuthorAliases, wouldCycle, type AliasTo, type AuthorRow } from "~/features/authorship/aliases";
import { aggregateShares, formatShare } from "./shares";
import { isExcluded } from "./count";
import { useShares, wantShares } from "./sharesModel";

/** The words per author as they were written: no aliases applied, so each duplicate shows on its own. */
function useRawRows(exclude: string[]) {
  const session = useSession();
  const perFile = useShares((s) => s.perFile);
  const authorsVersion = useShares((s) => s.authorsVersion);
  const server = useAuthorAliases((s) => s.authors);
  const aliases = useAuthorAliases((s) => s.aliases);
  return useMemo(() => {
    void authorsVersion;
    const raw = authorResolver(session.doc, permanentUsers(session.doc), new Map());
    const use = Object.keys(perFile).filter((p) => !isExcluded(p, exclude)).map((p) => perFile[p]!).filter(Boolean);
    const agg = aggregateShares(use, raw);
    return { total: agg.total, rows: buildAuthorRows(server, agg.rows, new Map(aliases.map((a) => [a.fromId, a]))) };
  }, [session, perFile, authorsVersion, server, aliases, exclude]);
}

/**
 * Give old text to the right person: assign an anonymous author to an account, or merge duplicates ("two Brians"). Only authors
 * that are not accounts can move. The server keeps the aliases; everyone sees the merged result at once.
 */
export function ManageAuthorsDialog({ open, onClose, projectId, exclude }: { open: boolean; onClose(): void; projectId: string; exclude: string[] }) {
  const accounts = isAccounts();
  const me = useAuth((s) => s.me?.user);
  const { total, rows } = useRawRows(exclude);
  const aliases = useAuthorAliases((s) => s.aliases);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [picked, setPicked] = useState<UserRef | null>(null);
  useEffect(() => { if (!open) return; wantShares(true); return () => wantShares(false); }, [open]);
  useEffect(() => { if (open) { setEditing(null); setPicked(null); } }, [open]);

  const byId = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);
  const groups = useMemo(() => sameNameGroups(rows), [rows]);
  const plan = useMemo(() => mergePlan(groups, aliasMap()), [groups]); // eslint-disable-line react-hooks/exhaustive-deps -- groups follow the aliases
  const nameOf = (id: string) => byId.get(id)?.name ?? aliases.find((a) => a.fromId === id)?.toName ?? "someone";

  const put = async (fromId: string, to: AliasTo, done?: string) => {
    setBusy(fromId);
    try { await authApi.setAuthorAlias(projectId, fromId, to); await refreshAuthorAliases(projectId); if (done) toast.success(done); setEditing(null); setPicked(null); }
    catch (e) { toast.error("Couldn’t change that", errorMessage(e)); }
    finally { setBusy(null); }
  };
  const mergeAll = async () => {
    setBusy("*");
    let failed = 0;
    for (const m of plan) { try { await authApi.setAuthorAlias(projectId, m.fromId, { authorId: m.toId }); } catch { failed++; } }
    await refreshAuthorAliases(projectId);
    setBusy(null);
    if (failed) toast.error(`Couldn’t merge ${failed} of ${plan.length}`); else toast.success(`Merged ${plan.length} ${plan.length === 1 ? "author" : "authors"}`);
  };

  const others = (r: AuthorRow) => rows.filter((o) => o.id !== r.id && !o.alias && !wouldCycle(aliasMap(), r.id, o.id));

  return (
    <Dialog open={open} onClose={onClose} title="Authors" width={560} description="Give old text to the right person, or merge duplicates."
      footer={<button type="button" className="btn btn--primary" onClick={onClose}>Done</button>}>
      {groups.length > 0 && (
        <div className="mau__suggest">
          <p className="acct__note">{groups.length === 1 ? `Two authors are called ${groups[0]![0]!.name}.` : `${groups.length} names appear more than once.`}</p>
          <button type="button" className="tbtn" disabled={busy !== null || plan.length === 0} onClick={() => void mergeAll()}>Merge same-name authors</button>
        </div>
      )}
      <ul className="ledger mau" aria-label="Authors">
        {rows.map((r) => (
          <li key={r.id} className={r.alias ? "is-off" : undefined}>
            <span className="mau__who"><Avatar identity={{ name: r.name, icon: r.icon ?? "robot", color: r.color }} size={20} live /><span className="ledger__name">{r.name.replace(/ \(agent\)$/, "")}</span>{r.kind !== "human" && <span className="ledger__facts">{r.kind === "agent" ? "agent" : "before tracking"}</span>}</span>
            <span className="ledger__lead" aria-hidden="true" />
            <span className="ledger__facts tnum">{r.words.toLocaleString()} · {total ? formatShare(r.words / total) : "0%"}</span>
            {r.alias ? (
              <span className="mau__act"><span className="ledger__facts">now {r.alias.toUserId ? r.alias.toName ?? "an account" : nameOf(r.alias.toAuthorId ?? "")}</span><button type="button" className="tbtn tbtn--quiet" disabled={busy !== null} onClick={() => void put(r.id, null, "Back to how it was written")}>Reset</button></span>
            ) : r.reassignable ? (
              <button type="button" className="tbtn" disabled={busy !== null} aria-expanded={editing === r.id} onClick={() => { setEditing(editing === r.id ? null : r.id); setPicked(null); }}>Assign to…</button>
            ) : <span className="mau__act" />}
            {editing === r.id && !r.alias && (
              <div className="mau__edit">
                {accounts && (
                  <>
                    <UserPicker id={`mau-${r.id}`} label="A person" picked={picked} onPick={(u) => { setPicked(u); if (u) void put(r.id, { userId: u.id }, `Assigned to ${u.displayName}`); }} autoFocus />
                    {me && <button type="button" className="tbtn" disabled={busy !== null} onClick={() => void put(r.id, { userId: me.id }, "Assigned to you")}>Assign to me</button>}
                  </>
                )}
                {others(r).length > 0 && (
                  <div className="field">
                    <label className="field__label" htmlFor={`mau-m-${r.id}`}>Merge into another author</label>
                    <select id={`mau-m-${r.id}`} className="input" value="" onChange={(e) => { if (e.target.value) void put(r.id, { authorId: e.target.value }, `Merged into ${nameOf(e.target.value)}`); }}>
                      <option value="">Choose…</option>
                      {[...others(r)].sort((a, b) => Number(b.name === r.name) - Number(a.name === r.name)).map((o) => <option key={o.id} value={o.id}>{o.name.replace(/ \(agent\)$/, "")}{o.name === r.name ? " (same name)" : ""}</option>)}
                    </select>
                  </div>
                )}
              </div>
            )}
          </li>
        ))}
        {rows.length === 0 && <li className="acct__note">No authors yet.</li>}
      </ul>
    </Dialog>
  );
}
