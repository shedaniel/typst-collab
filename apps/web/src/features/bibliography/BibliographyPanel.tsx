import { useCan } from "~/features/auth/access";
import { VIEW_ONLY_HINT } from "~/features/auth/menuGate";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { BookMarked, ChevronRight, Copy, FileCode2, MoreHorizontal, Pencil, Plus, Quote, Search, Trash2, TriangleAlert, X } from "lucide-react";
import { useSession } from "~/features/collab/hooks";
import type { CollabSession } from "~/features/collab/session";
import { Menu, useMenu, type MenuItem } from "~/ui/Menu";
import { Tip } from "~/ui/Tooltip";
import { confirmDialog } from "~/ui/confirm";
import { toast } from "~/lib/toasts";
import { deleteEntryEdit } from "./bibtex";
import { bibIndexFor, shortCitation, type BibSnapshot, type RefItem } from "./bibIndex";
import { addBibliographyCall, editFile, insertCitation, jumpTo, textOf } from "./actions";
import { itemId, useBibUi } from "./bibUi";
import { referenceParts, typeLabel } from "./format";
import { EntryDialog } from "./EntryDialog";
import { AddDialog } from "./AddDialog";
import "./bibliography.css";

type Sort = "key" | "author" | "year" | "title" | "recent";
type Filter = "all" | "used" | "unused";
const SORTS: { id: Sort; label: string }[] = [
  { id: "author", label: "Author" }, { id: "year", label: "Year (newest)" }, { id: "title", label: "Title" }, { id: "key", label: "Key" }, { id: "recent", label: "Recently added" },
];
const PREFS_KEY = "typst-collab:bib-prefs";
const loadPrefs = (): { sort: Sort; filter: Filter } => {
  try { const v = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "null") as { sort?: Sort; filter?: Filter } | null; return { sort: v?.sort ?? "author", filter: v?.filter ?? "all" }; } catch { return { sort: "author", filter: "all" }; }
};

export function useBibSnapshot(session: CollabSession): BibSnapshot {
  const index = bibIndexFor(session.doc);
  return useSyncExternalStore(index.subscribe, index.get);
}

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export function BibliographyPanel() {
  const session = useSession();
  const snap = useBibSnapshot(session);
  const [q, setQ] = useState("");
  const [{ sort, filter }, setPrefs] = useState(loadPrefs);
  const open = useBibUi((s) => s.open);
  const reveal = useBibUi((s) => s.reveal);
  const setUi = useBibUi((s) => s.set);
  const add = useMenu();
  const { canEdit } = useCan();
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => { try { localStorage.setItem(PREFS_KEY, JSON.stringify({ sort, filter })); } catch { /* private mode */ } }, [sort, filter]);

  const uses = (it: RefItem) => snap.usesByKey.get(it.key)?.length ?? 0;
  const shown = useMemo(() => {
    const words = fold(q).split(/\s+/).filter(Boolean);
    const list = snap.items.filter((it) => {
      const n = snap.usesByKey.get(it.key)?.length ?? 0;
      if (filter === "used" && !n) return false;
      if (filter === "unused" && n) return false;
      if (!words.length) return true;
      const hay = fold(`${it.key} ${it.title} ${it.authors.join(" ")} ${it.year} ${it.venue} ${it.doi}`);
      return words.every((w) => hay.includes(w));
    });
    const by = (f: (it: RefItem) => string) => (a: RefItem, b: RefItem) => f(a).localeCompare(f(b), undefined, { sensitivity: "base", numeric: true });
    switch (sort) {
      case "key": list.sort(by((x) => x.key)); break;
      case "title": list.sort(by((x) => x.title.replace(/^(the|a|an)\s+/i, ""))); break;
      case "year": list.sort((a, b) => (b.year || "0").localeCompare(a.year || "0") || a.key.localeCompare(b.key)); break;
      case "recent": list.sort((a, b) => a.path.localeCompare(b.path) || b.order - a.order); break;
      default: list.sort((a, b) => by((x) => `${x.authors[0] ?? x.title} ${x.year}`)(a, b) || a.key.localeCompare(b.key));
    }
    return list;
  }, [snap, q, sort, filter]);

  // scroll a revealed row into view (from an editor hover card or after adding)
  useEffect(() => {
    if (!reveal) return;
    requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(reveal.id)}"]`)?.scrollIntoView({ block: "nearest" }));
  }, [reveal, shown]);

  const counts = useMemo(() => {
    let used = 0;
    for (const it of snap.items) if (snap.usesByKey.get(it.key)?.length) used++;
    return { all: snap.items.length, used, unused: snap.items.length - used };
  }, [snap]);

  const dupes = useMemo(() => [...snap.byKey].filter(([, l]) => l.length > 1).map(([k]) => k), [snap]);
  const target = snap.bibliographyPaths[0] ?? snap.bibFiles[0] ?? "refs.bib";
  const addItems: MenuItem[] = [
    { id: "lookup", needs: "edit", label: "Look up DOI, arXiv or ISBN…", icon: <Search size={14} />, onSelect: () => setUi({ dialog: { kind: "add", tab: "lookup" } }) },
    { id: "paste", needs: "edit", label: "Paste BibTeX…", icon: <FileCode2 size={14} />, onSelect: () => setUi({ dialog: { kind: "add", tab: "paste" } }) },
    { id: "new", needs: "edit", label: "New entry…", icon: <Pencil size={14} />, onSelect: () => setUi({ dialog: { kind: "new" } }) },
  ];

  const onListKey = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home" && e.key !== "End") return;
    const rows = [...(listRef.current?.querySelectorAll<HTMLButtonElement>(".bib-item__main") ?? [])];
    const i = rows.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0 && e.key !== "Home") return;
    e.preventDefault();
    const next = e.key === "Home" ? 0 : e.key === "End" ? rows.length - 1 : Math.max(0, Math.min(rows.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)));
    rows[next]?.focus();
  };

  return (
    <div className="bib">
      <div className="bib__head">
        <h2 className="panel-title">Bibliography</h2>
        {snap.items.length > 0 && <span className="bib__count tnum">{snap.items.length}</span>}
        <span className="bib__spacer" />
        <Tip label="Add references" desc={canEdit ? "Look up a DOI, arXiv ID or ISBN, paste BibTeX, or type an entry" : VIEW_ONLY_HINT}>
          <button ref={add.ref} type="button" className="icon-btn icon-btn--sm" aria-label="Add references" disabled={!canEdit} aria-haspopup="menu" aria-expanded={add.open} onClick={add.toggle}><Plus size={15} /></button>
        </Tip>
        <Menu open={add.open} onClose={add.close} anchor={add.ref} placement="bottom-end" items={addItems} label="Add references" />
      </div>

      {snap.items.length > 0 && (
        <div className="bib__tools">
          <div className="bib__searchwrap">
            <Search size={13} className="bib__searchicon" aria-hidden="true" />
            <input className="input bib__search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search title, author, key…" aria-label="Search references" spellCheck={false}
              onKeyDown={(e) => { if (e.key === "Escape" && q) { e.stopPropagation(); setQ(""); } if (e.key === "ArrowDown") { e.preventDefault(); listRef.current?.querySelector<HTMLElement>(".bib-item__main")?.focus(); } }} />
            {q && <button type="button" className="icon-btn icon-btn--sm bib__clear" aria-label="Clear search" onClick={() => setQ("")}><X size={13} /></button>}
          </div>
          <div className="bib__row">
            <div className="segmented bib__filter" role="group" aria-label="Show">
              {(["all", "used", "unused"] as const).map((f) => (
                <button key={f} type="button" aria-pressed={filter === f} onClick={() => setPrefs((p) => ({ ...p, filter: f }))}>
                  {f === "all" ? "All" : f === "used" ? "Cited" : "Unused"}<span className="bib__fcount tnum">{counts[f]}</span>
                </button>
              ))}
            </div>
            <select className="input bib__sort" value={sort} onChange={(e) => setPrefs((p) => ({ ...p, sort: e.target.value as Sort }))} aria-label="Sort by">
              {SORTS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
            </select>
          </div>
        </div>
      )}

      {snap.items.length > 0 && !snap.hasBibliography && (
        <div className="bib__notice" role="note">
          <TriangleAlert size={14} aria-hidden="true" />
          <span>Citations only appear once a <code>#bibliography(…)</code> call is in the document.</span>
          <button type="button" className="btn btn--sm" onClick={() => addBibliographyCall(session, target)}>Add one</button>
        </div>
      )}
      {(dupes.length > 0 || snap.errors.length > 0) && (
        <div className="bib__notice bib__notice--warn" role="note">
          <TriangleAlert size={14} aria-hidden="true" />
          <span>
            {dupes.length > 0 && <>Duplicate key{dupes.length > 1 ? "s" : ""}: {dupes.slice(0, 3).map((d) => <code key={d}>{d}</code>)}{dupes.length > 3 && "…"}. </>}
            {snap.errors.length > 0 && <>{snap.errors.length} entr{snap.errors.length > 1 ? "ies" : "y"} could not be read: <button type="button" className="bib__link" onClick={() => jumpTo(snap.errors[0]!.path, snap.errors[0]!.line)}>{snap.errors[0]!.path}:{snap.errors[0]!.line}</button></>}
          </span>
        </div>
      )}

      {snap.items.length === 0 ? (
        <div className="bib__empty">
          <BookMarked size={22} className="bib__empty-icon" aria-hidden="true" />
          <p className="bib__empty-title">No references yet</p>
          <p className="bib__empty-text">{snap.bibFiles.length ? `${snap.bibFiles.join(", ")} has no entries.` : "Add a reference and a refs.bib file is created for you."} Look one up by DOI, arXiv ID or ISBN, or paste BibTeX from Google Scholar or Zotero.</p>
          <div className="bib__empty-actions">
            <button type="button" className="btn btn--sm btn--primary" onClick={() => setUi({ dialog: { kind: "add", tab: "lookup" } })}><Search size={13} /> Look up</button>
            <button type="button" className="btn btn--sm" onClick={() => setUi({ dialog: { kind: "add", tab: "paste" } })}>Paste BibTeX</button>
          </div>
        </div>
      ) : (
        <ul ref={listRef} className="bib__list" aria-label="References" onKeyDown={onListKey}>
          {shown.length === 0 && <li className="bib__none">Nothing matches{q ? ` “${q}”` : ""}.</li>}
          {shown.map((it) => (
            <Row key={itemId(it)} it={it} uses={uses(it)} open={open === itemId(it)} snap={snap} session={session}
              onToggle={() => setUi({ open: open === itemId(it) ? null : itemId(it) })} multiFile={snap.bibFiles.length + snap.yamlFiles.length > 1} />
          ))}
        </ul>
      )}
      <EntryDialog />
      <AddDialog />
    </div>
  );
}

function Row({ it, uses, open, onToggle, snap, session, multiFile }: { it: RefItem; uses: number; open: boolean; onToggle(): void; snap: BibSnapshot; session: CollabSession; multiFile: boolean }) {
  const more = useMenu();
  const setUi = useBibUi((s) => s.set);
  const parts = referenceParts(it);
  const editable = it.format === "bibtex";
  const { canEdit } = useCan();
  const useList = snap.usesByKey.get(it.key) ?? [];
  const files = new Set(useList.map((u) => u.path));

  const remove = async () => {
    const msg = uses
      ? `${uses} citation${uses > 1 ? "s" : ""} in ${files.size} file${files.size > 1 ? "s" : ""} use${uses === 1 ? "s" : ""} this entry. They will show as errors until you remove or replace them.`
      : "It isn’t cited anywhere in the project.";
    if (!(await confirmDialog({ title: `Delete “${it.key}”?`, message: `${msg} The entry is removed from ${it.path}; undo it from version history if needed.`, confirmLabel: "Delete entry", danger: true }))) return;
    const src = textOf(session, it.path);
    const same = bibIndexFor(session.doc).parsed(it.path)?.entries.filter((e) => e.key === it.key) ?? [];
    const entry = src != null ? same.find((e) => e.range.from === it.entry?.range.from) ?? same[0] : null;
    if (src == null || !entry) { toast.error("The entry changed meanwhile", "Try again."); return; }
    editFile(session, it.path, [deleteEntryEdit(src, entry)]);
    toast.success(`Deleted ${it.key}`);
  };

  const items: MenuItem[] = [
    { id: "cite", needs: "edit", label: "Insert as #cite(…)", icon: <Quote size={14} />, onSelect: () => insertCitation(it.key, "cite") },
    { id: "copy", label: "Copy key", icon: <Copy size={14} />, onSelect: () => { void navigator.clipboard?.writeText(it.key); toast.success("Copied", it.key); } },
    { id: "src", label: `Show in ${it.path.split("/").pop()}`, icon: <FileCode2 size={14} />, onSelect: () => jumpTo(it.path, it.line) },
    ...(editable ? [{ separator: true } as const, { id: "del", needs: "edit" as const, label: "Delete entry…", icon: <Trash2 size={14} />, danger: true, onSelect: () => void remove() }] : []),
  ];

  return (
    <li className={`bib-item${open ? " is-open" : ""}`} data-id={itemId(it)}>
      <div className="bib-item__line">
        <button type="button" className="bib-item__main" aria-expanded={open} onClick={onToggle}
          onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); insertCitation(it.key); } }}>
          <ChevronRight size={12} className="bib-item__chev" aria-hidden="true" />
          <span className="bib-item__text">
            <span className="bib-item__title">{parts.title}</span>
            <span className="bib-item__meta">{[it.authors.length ? shortCitation(it) : `${typeLabel(it.type)}${it.year ? ` (${it.year})` : ""}`, it.venue || it.url.replace(/^https?:\/\/(www\.)?/, "").split("/")[0]].filter(Boolean).join(" · ")}</span>
            <span className="bib-item__foot">
              <code className="bib-item__key">{it.key}</code>
              <span className={`bib-uses${uses ? "" : " is-unused"}`}>{uses ? `${uses}×` : "unused"}</span>
            </span>
          </span>
        </button>
        <Tip label={`Insert @${it.key}`} desc="At the editor cursor" shortcut="Mod-Enter">
          <button type="button" className="icon-btn icon-btn--sm bib-item__quick" aria-label={`Insert citation ${it.key}`} onClick={() => insertCitation(it.key)}><Quote size={13} /></button>
        </Tip>
      </div>
      {open && (
        <div className="bib-item__detail">
          <p className="bib-ref">
            {parts.authors && <span>{parts.authors} </span>}
            {parts.year && <span>({parts.year}). </span>}
            <span className="bib-ref__title">{parts.title}.</span>
            {parts.venue && <> <em>{parts.venue}</em>{parts.details ? `, ${parts.details}` : ""}.</>}
            {parts.doi && <> <a href={`https://doi.org/${parts.doi}`} target="_blank" rel="noreferrer noopener" className="bib-ref__link">doi:{parts.doi}</a></>}
            {!parts.doi && parts.url && <> <a href={parts.url} target="_blank" rel="noreferrer noopener" className="bib-ref__link">{parts.url.replace(/^https?:\/\//, "")}</a></>}
          </p>
          <div className="bib-item__tags">
            <span className="badge">{typeLabel(it.type)}</span>
            {(multiFile || it.format === "hayagriva") && <span className="badge" title={it.path}>{it.path.split("/").pop()}</span>}
            {it.format === "hayagriva" && <span className="bib-item__ro">Hayagriva · read-only here</span>}
          </div>
          {useList.length > 0 && (
            <div className="bib-uselist">
              <span className="bib-uselist__label">Cited in</span>
              {useList.slice(0, 8).map((u, i) => (
                <button key={i} type="button" className="bib-uselist__item" onClick={() => jumpTo(u.path, u.line, u.column)}>
                  <span className="bib-uselist__file">{u.path.split("/").pop()}</span><span className="tnum">:{u.line}</span>
                </button>
              ))}
              {useList.length > 8 && <span className="bib-uselist__more">+{useList.length - 8} more</span>}
            </div>
          )}
          <div className="bib-item__actions">
            <button type="button" className="btn btn--sm" disabled={!canEdit} title={canEdit ? undefined : VIEW_ONLY_HINT} onClick={() => insertCitation(it.key)}><Quote size={13} /> Cite</button>
            {editable && canEdit
              ? <button type="button" className="btn btn--sm" onClick={() => setUi({ dialog: { kind: "edit", key: it.key, path: it.path } })}><Pencil size={13} /> Edit</button>
              : <button type="button" className="btn btn--sm" onClick={() => jumpTo(it.path, it.line)}><FileCode2 size={13} /> Source</button>}
            <Tip label="More actions">
              <button ref={more.ref} type="button" className="icon-btn icon-btn--sm" aria-label="More actions" aria-haspopup="menu" aria-expanded={more.open} onClick={more.toggle}><MoreHorizontal size={15} /></button>
            </Tip>
            <Menu open={more.open} onClose={more.close} anchor={more.ref} placement="bottom-end" items={items} label={`Actions for ${it.key}`} />
          </div>
        </div>
      )}
    </li>
  );
}
