import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import type { AuditEntryInfo } from "@typst-collab/shared";
import { errorMessage } from "~/lib/api";
import { ipsVisible } from "~/lib/auth";
import { formatIp } from "~/lib/ip";
import { absoluteTime, relativeTime } from "~/lib/time";
import { adminApi } from "./authApi";
import { AUDIT_GROUPS, AUDIT_RANGES, describeAudit, rangeBounds, targetDetail, type AuditRange } from "./audit";

const PAGE = 100;

function Row({ e, nameOf }: { e: AuditEntryInfo; nameOf(id: string): string | null }) {
  const [open, setOpen] = useState(false);
  const d = describeAudit(e, nameOf);
  const showIp = ipsVisible();
  return (
    <li className={`aud__row aud__row--${d.tone}`}>
      <button type="button" className="aud__main" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <ChevronRight size={14} className="aud__chev" aria-hidden="true" />
        <time className="aud__time tnum" dateTime={new Date(e.at).toISOString()} title={absoluteTime(e.at)}>{relativeTime(e.at)}</time>
        <span className="aud__text">{d.text}</span>
        {showIp && e.actorIp && <span className="aud__ip tnum">{formatIp(e.actorIp).text}</span>}
      </button>
      {open && (
        <div className="aud__detail">
          <dl>
            <dt>When</dt><dd>{absoluteTime(e.at)}</dd>
            <dt>Kind</dt><dd><code>{e.kind}</code></dd>
            <dt>By</dt><dd>{e.actor ? `${e.actor.displayName} (@${e.actor.username})` : "No account (the server or an anonymous visitor)"}</dd>
            {e.target && <><dt>Target</dt><dd>{(() => { const t = targetDetail(e); return <>{t.text}{t.id ? <>{t.text ? " " : null}<code>{t.id}</code></> : null}</>; })()}</dd></>}
            <dt>Address</dt><dd>{showIp ? (e.actorIp ? formatIp(e.actorIp, true).text : "Not recorded") : "Hidden by the server’s SHOW_IPS setting"}</dd>
          </dl>
          {e.detail && <pre className="aud__json" aria-label="Detail">{JSON.stringify(e.detail, null, 2)}</pre>}
        </div>
      )}
    </li>
  );
}

/** `/admin/audit`: the last 90 days, newest first, with filters and paging as you scroll. */
export function AuditPanel() {
  const [custom, setCustom] = useState({ from: "", to: "" });
  const [kind, setKind] = useState(""); const [actor, setActor] = useState(""); const [range, setRange] = useState<AuditRange>("all");
  const [entries, setEntries] = useState<AuditEntryInfo[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [done, setDone] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actorQ, setActorQ] = useState("");
  const [names, setNames] = useState<Map<string, string>>(new Map());
  useEffect(() => { adminApi.users().then((u) => setNames(new Map(u.map((x) => [x.id, x.displayName]))), () => undefined); }, []);
  const nameOf = useCallback((id: string) => names.get(id) ?? null, [names]);
  const seq = useRef(0);
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => { const t = window.setTimeout(() => setActorQ(actor.trim()), 300); return () => window.clearTimeout(t); }, [actor]);

  const fetchPage = useCallback(async (before: number | null, replace: boolean) => {
    const mine = ++seq.current;
    setLoading(true); setError(null);
    try {
      const r = await adminApi.audit({ limit: PAGE, before, kind: kind || undefined, actor: actorQ || undefined, ...rangeBounds(range, custom) });
      if (mine !== seq.current) return;
      setEntries((cur) => (replace ? r.entries : [...cur, ...r.entries]));
      setNext(r.nextBefore); setDone(r.nextBefore === null);
    } catch (e) { if (mine === seq.current) setError(errorMessage(e)); }
    finally { if (mine === seq.current) setLoading(false); }
  }, [kind, actorQ, range, custom]);
  useEffect(() => { setEntries([]); setNext(null); setDone(false); void fetchPage(null, true); }, [fetchPage]);

  const more = useCallback(() => { if (!loading && !done && next !== null) void fetchPage(next, false); }, [loading, done, next, fetchPage]);
  useEffect(() => {
    const el = sentinel.current; if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((xs) => { if (xs.some((x) => x.isIntersecting)) more(); }, { rootMargin: "240px" });
    io.observe(el); return () => io.disconnect();
  }, [more]);

  return (
    <div className="acct__col acct__col--wide">
      <h1 className="acct__h">Audit log</h1>
      <div className="adm__tools">
        <select className="input aud__sel" aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">All kinds</option>
          {AUDIT_GROUPS.map((g) => <optgroup key={g.label} label={g.label}>{g.kinds.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}</optgroup>)}
        </select>
        <input className="input adm__search" type="search" placeholder="Person (username or id)" aria-label="Person" value={actor} onChange={(e) => setActor(e.target.value)} />
        <select className="input aud__sel" aria-label="Time range" value={range} onChange={(e) => setRange(e.target.value as AuditRange)}>
          {AUDIT_RANGES.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
        </select>
        {range === "custom" && (
          <>
            <label className="aud__when"><span>From</span><input type="datetime-local" className="input" value={custom.from} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} /></label>
            <label className="aud__when"><span>Until</span><input type="datetime-local" className="input" value={custom.to} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} /></label>
          </>
        )}
        <span className="acct__note tnum" style={{ marginLeft: "auto" }}>{entries.length} shown · kept 90 days</span>
      </div>
      {error && <p className="field__error" role="alert">{error}</p>}
      <ul className="aud" aria-label="Audit entries">
        {entries.map((e) => <Row key={e.id} e={e} nameOf={nameOf} />)}
        {!loading && entries.length === 0 && !error && <li className="aud__empty">Nothing matches these filters.</li>}
      </ul>
      <div ref={sentinel} className="aud__more">
        {loading ? <span className="acct__note">Loading…</span> : !done && next !== null ? <button type="button" className="btn btn--sm" onClick={more}>Load older entries</button> : entries.length > 0 ? <span className="acct__note">That is everything in this range.</span> : null}
      </div>
    </div>
  );
}
