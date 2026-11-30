import { useMemo, useState } from "react";
import { ChevronDown, Info } from "lucide-react";
import { getAuthors } from "@typst-collab/shared";
import { Avatar } from "~/ui/Avatar";
import { Tip } from "~/ui/Tooltip";
import { useSession, useCollaborators } from "~/features/collab/hooks";
import { agentLabel, authorIdOf, authorResolver, type Author } from "~/features/authorship/attribution";
import { permanentUsers } from "~/features/authorship/registry";
import { aliasApplier, useAuthorAliases } from "~/features/authorship/aliases";
import { formatIp } from "~/lib/ip";
import { authorId } from "~/lib/identity";
import { aggregateShares, foldOthers, formatShare, UNKNOWN_AUTHOR, type AuthorShare } from "./shares";
import { useShares } from "./sharesModel";
import { isExcluded } from "./count";
import { ManageAuthorsDialog } from "./ManageAuthors";
import { useCan } from "~/features/auth/access";
import { useWorkspace } from "~/features/workspace/store";

const kindGroup = (a: Author) => (a.kind === "human" ? "people" : "agents");

/** The attribution limits, said once, where the numbers are. */
export const SHARES_NOTE = "A word belongs to whoever wrote most of its letters. Deleted text is not attributed; text someone restores, moves or pastes counts for them. Text from before authorship tracking shows as “Server / agent” or “Unknown”.";

/** Shares of words by author for the given files, with the current names and colours, resolved live. */
export function useAuthorShares(paths: string[] | null, exclude: string[]) {
  const session = useSession();
  const perFile = useShares((s) => s.perFile);
  const authorsVersion = useShares((s) => s.authorsVersion);
  const aliasVersion = useAuthorAliases((s) => s.version);
  const computing = useShares((s) => s.computing);
  const resolve = useMemo(() => { void authorsVersion; void aliasVersion; return authorResolver(session.doc, permanentUsers(session.doc)); }, [session, authorsVersion, aliasVersion]);
  const mapUnknown = useMemo(() => { void aliasVersion; return aliasApplier(session.doc); }, [session, aliasVersion]);
  const agg = useMemo(() => {
    const use = paths ?? Object.keys(perFile).filter((p) => !isExcluded(p, exclude));
    return aggregateShares(use.map((p) => perFile[p]).filter((r): r is Record<number, number> => !!r), resolve, mapUnknown);
  }, [perFile, paths, exclude, resolve, mapUnknown]);
  return { ...agg, computing, ready: Object.keys(perFile).length > 0 };
}

/** One line for the status-bar tooltip: the top two authors of the whole project. */
export function shareSummary(rows: AuthorShare[]): string {
  if (!rows.length) return "";
  const name = (a: Author) => a.name.replace(/ \(agent\)$/, "");
  return `Written by ${rows.slice(0, 2).map((r) => `${name(r.author)} ${formatShare(r.share)}`).join(" · ")}${rows.length > 2 ? ` · +${rows.length - 2}` : ""}`;
}

function Mark({ author }: { author: Author }) {
  if (author.key === UNKNOWN_AUTHOR.key) return <span className="wc-au__unknown" aria-hidden="true">?</span>;
  return <Avatar identity={{ name: author.name, icon: author.icon ?? "robot", color: author.color }} size={18} live />;
}

function useOnline() {
  const session = useSession();
  const people = useCollaborators(session);
  return useMemo(() => {
    const authors = getAuthors(session.doc);
    const m = new Map<string, { ip?: string }>();
    for (const p of people) {
      const e = authors.get(String(p.clientId));
      const info = { ip: p.user.ip };
      m.set(p.isSelf ? authorId() : e ? authorIdOf(e) : `n:${p.user.name}`, info); // this session has no entry until it first edits
      m.set(`name:${p.user.name}`, info); // an agent or an older entry: match by its current name
    }
    return m;
  }, [people, session]);
}

/** Stacked bar in the authors' colours (the same colours as the authorship tint). */
export function ShareBar({ rows, label }: { rows: AuthorShare[]; label?: string }) {
  const sum = rows.reduce((n, r) => n + r.words, 0) || 1;
  return (
    <div className="wc-bar" role="img" aria-label={label ?? "Share of words by author"}>
      {rows.map((r) => <span key={r.key} className="wc-bar__seg" style={{ flexGrow: r.words / sum, background: r.author.color }} title={`${r.author.name}: ${r.words.toLocaleString()} words, ${formatShare(r.share)}`} />)}
    </div>
  );
}

function Row({ r, online }: { r: AuthorShare; online?: { ip?: string } }) {
  const ip = online?.ip ? formatIp(online.ip, false).text : null;
  const name = r.author.name.replace(/ \(agent\)$/, "");
  return (
    <li className="wc-au" title={`${r.author.kind === "agent" && r.author.owner ? agentLabel(r.author.name, r.author.owner) : r.author.name}${ip ? `\n${ip}` : ""}\n${r.words.toLocaleString()} words · ${formatShare(r.share)}`} data-author={r.key} style={{ ["--ac" as string]: r.author.color }}>
      <Mark author={r.author} />
      <span className="wc-au__name"><span className="wc-au__text">{name}</span>{r.author.kind === "agent" && <span className="wc-au__chip">agent</span>}{r.author.kind === "agent" && r.author.owner && <span className="wc-au__owner">— {r.author.owner}</span>}{online && <span className="wc-au__online" role="img" aria-label="online now" />}</span>
      <span className="wc-au__words tnum">{r.words.toLocaleString()}</span>
      <span className="wc-au__pct tnum">{formatShare(r.share)}</span>
    </li>
  );
}

/** "Written by": who wrote the words in this file or the whole project. */
export function AuthorShares({ active, exclude }: { active: string | null; exclude: string[] }) {
  const [scope, setScope] = useState<"file" | "project">("project");
  const [people, setPeople] = useState(true);
  const [agents, setAgents] = useState(true);
  const [more, setMore] = useState(false);
  const [managing, setManaging] = useState(false);
  const { canManage } = useCan();
  const aliasesAvailable = useAuthorAliases((s) => s.available === true);
  const projectId = useWorkspace((s) => s.projectId) ?? "";
  const online = useOnline();
  const paths = useMemo(() => (scope === "file" ? (active ? [active] : []) : null), [scope, active]);
  const { total, rows, computing, ready } = useAuthorShares(paths, exclude);

  const shown = rows.filter((r) => (kindGroup(r.author) === "people" ? people : agents));
  const { top, others } = foldOthers(shown);
  const hasAgents = rows.some((r) => kindGroup(r.author) === "agents");
  const hasPeople = rows.some((r) => kindGroup(r.author) === "people");
  const otherWords = others.reduce((n, r) => n + r.words, 0);

  return (
    <section className="wc-shares" aria-label="Written by">
      <header className="wc-shares__head">
        <h3 className="wc-shares__title">Written by</h3>
        <Tip label="How this is attributed" desc="Deleted text is not attributed; restored or moved text counts for whoever re-inserted it." side="top">
          <span className="wc-shares__info" tabIndex={0} role="img" aria-label={SHARES_NOTE}><Info size={13} /></span>
        </Tip>
        <div className="segmented wc-shares__scope" role="group" aria-label="Scope">
          <button type="button" aria-pressed={scope === "file"} onClick={() => setScope("file")}>This file</button>
          <button type="button" aria-pressed={scope === "project"} onClick={() => setScope("project")}>Whole project</button>
        </div>
      </header>

      {!ready && computing && <div className="wc-shares__loading" aria-busy="true"><span className="skeleton" style={{ width: "100%", height: 10 }} /><span className="skeleton" style={{ width: "70%", height: 10 }} /></div>}
      {ready && total === 0 && <p className="wc__none">No words yet{scope === "file" ? " in this file" : ""}.</p>}
      {ready && total > 0 && (
        <>
          {rows.length === 1 ? (
            <p className="wc-shares__solo">Everything here was written by one author.</p>
          ) : (
            <ShareBar rows={shown.length ? shown : rows} />
          )}
          {hasPeople && hasAgents && (
            <div className="wc-shares__filter" role="group" aria-label="Show">
              <button type="button" className="wc-chip" aria-pressed={people} onClick={() => setPeople((v) => !v)}>People</button>
              <button type="button" className="wc-chip" aria-pressed={agents} onClick={() => setAgents((v) => !v)}>Agents</button>
            </div>
          )}
          <ul className="wc-shares__list">
            {top.map((r) => <Row key={r.key} r={r} online={online.get(r.key) ?? online.get(`name:${r.author.name}`)} />)}
            {others.length > 0 && (
              <li className="wc-au wc-au--others">
                <button type="button" className="wc-au__more" aria-expanded={more} onClick={() => setMore((v) => !v)}>
                  <ChevronDown size={13} className={more ? "is-open" : ""} aria-hidden="true" />
                  <span>{others.length} others</span>
                  <span className="wc-au__words tnum">{otherWords.toLocaleString()}</span>
                  <span className="wc-au__pct tnum">{formatShare(otherWords / total)}</span>
                </button>
              </li>
            )}
            {more && others.map((r) => <Row key={r.key} r={r} online={online.get(r.key) ?? online.get(`name:${r.author.name}`)} />)}
          </ul>
          <p className="wc-shares__sum tnum">{total.toLocaleString()} words {scope === "file" ? "in this file" : "in the counted files"}</p>
        </>
      )}
      <p className="wc-shares__note">{SHARES_NOTE}</p>
      {canManage && aliasesAvailable && <button type="button" className="tbtn tbtn--quiet wc-shares__manage" onClick={() => setManaging(true)}>Manage authors…</button>}
      {managing && <ManageAuthorsDialog open onClose={() => setManaging(false)} projectId={projectId} exclude={exclude} />}
    </section>
  );
}

/** Mini split of one file, under its row in the per-file table. */
export function FileSplit({ path }: { path: string }) {
  const { rows } = useAuthorShares([path], []);
  if (!rows.length) return <div className="wc-split wc-split--empty">No attributed words.</div>;
  return (
    <div className="wc-split">
      <ShareBar rows={rows} label={`Who wrote ${path}`} />
      <p className="wc-split__text">{rows.slice(0, 4).map((r) => `${r.author.name.replace(/ \(agent\)$/, "")} ${formatShare(r.share)}`).join(" · ")}{rows.length > 4 ? ` · +${rows.length - 4}` : ""}</p>
    </div>
  );
}
