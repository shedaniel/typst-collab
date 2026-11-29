import { useMemo, useState, type ReactNode } from "react";
import { ChevronRight, Code2, Image as ImageIcon, Shapes, Table2, Tag } from "lucide-react";
import { useWorkspace } from "~/features/workspace/store";
import type { FigureInfo, LabelSummary, Loc, TodoInfo } from "./scan";

const jumpTo = (l: Loc) => useWorkspace.getState().goto({ path: l.path, line: l.line, column: l.column });

/** Groups items by file, the active file first. */
function byFile<T extends Loc>(items: T[], active: string | null): [string, T[]][] {
  const m = new Map<string, T[]>();
  for (const it of items) { const a = m.get(it.path) ?? []; a.push(it); m.set(it.path, a); }
  return [...m.entries()].sort(([a], [b]) => Number(b === active) - Number(a === active) || a.localeCompare(b));
}

function FileGroups<T extends Loc>({ items, render, empty }: { items: T[]; render(item: T): ReactNode; empty: ReactNode }) {
  const active = useWorkspace((s) => s.active);
  const groups = byFile(items, active);
  if (!items.length) return <p className="st-empty">{empty}</p>;
  const single = groups.length === 1;
  return (
    <div className="st-list">
      {groups.map(([path, list]) => (
        <section key={path} className="st-file">
          {!single && <h3 className="st-file__name" title={path}>{path}<span className="st-count tnum">{list.length}</span></h3>}
          {list.map(render)}
        </section>
      ))}
    </div>
  );
}

const match = (q: string, ...parts: (string | null | undefined)[]) => !q || parts.some((p) => p?.toLowerCase().includes(q));

export function LabelsList({ labels, filter }: { labels: LabelSummary[]; filter: string }) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const q = filter.trim().toLowerCase();
  const shown = labels.filter((l) => match(q, l.name, l.defs[0]?.context));
  const flat = shown.map((l) => ({ ...l.defs[0]!, summary: l }));
  return (
    <FileGroups
      items={flat}
      empty={labels.length ? <>No label matches “{filter}”.</> : <>No labels yet. Put <code>&lt;name&gt;</code> after a heading or figure, then reference it with <code>@name</code>.</>}
      render={(d) => {
        const l = d.summary;
        const n = l.uses.length;
        const isOpen = open.has(l.name);
        const dup = l.defs.length > 1;
        return (
          <div key={`${l.name}-${d.offset}`} className="st-label">
            <div className="st-item st-item--split">
              <button type="button" className="st-twisty-btn" aria-expanded={isOpen} aria-label={isOpen ? `Hide uses of ${l.name}` : `Show uses of ${l.name}`} disabled={!n}
                onClick={() => setOpen((s) => { const x = new Set(s); if (!x.delete(l.name)) x.add(l.name); return x; })}>
                <ChevronRight size={13} className={`st-group__chev${isOpen ? " is-open" : ""}`} />
              </button>
              <button type="button" className="st-item__main" onClick={() => jumpTo(d)} title={d.context}>
                <Tag size={13} className="st-ico st-ico--label" />
                <span className="st-title st-mono">{l.name}</span>
                {dup && <span className="badge badge--error" title="Defined more than once">×{l.defs.length}</span>}
                <span className={`st-uses${n ? "" : " is-zero"}`} title={n ? `${n} reference${n === 1 ? "" : "s"}` : "Not referenced"}>{n || "unused"}</span>
              </button>
            </div>
            {isOpen && (
              <div className="st-uselist">
                {l.uses.map((u, i) => (
                  <button key={i} type="button" className="st-use" onClick={() => jumpTo(u)} title={`${u.path}:${u.line}`}>
                    <span className="st-use__ctx">{u.context}</span><span className="st-line tnum">{u.path.split("/").pop()}:{u.line}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        );
      }}
    />
  );
}

const KIND_ICON = { image: ImageIcon, table: Table2, raw: Code2, other: Shapes } as const;

export function FiguresList({ figures, filter, tables }: { figures: FigureInfo[]; filter: string; tables?: boolean }) {
  const q = filter.trim().toLowerCase();
  const all = tables ? figures.filter((f) => f.kind === "table") : figures.filter((f) => !f.bare);
  const shown = useMemo(() => all.filter((f) => match(q, f.caption, f.label, f.kind)), [all, q]);
  return (
    <FileGroups
      items={shown}
      empty={all.length ? <>Nothing matches “{filter}”.</> : tables ? <>No tables yet. Insert one from the toolbar.</> : <>No figures yet. Wrap an image or table in <code>#figure(…)</code> to number and caption it.</>}
      render={(f) => {
        const Icon = KIND_ICON[f.kind];
        return (
          <button key={f.offset} type="button" className="st-item st-item--fig" onClick={() => jumpTo(f)}>
            <Icon size={13} className={`st-ico st-ico--${f.kind}`} />
            <span className="st-fig">
              <span className={`st-title${f.caption ? "" : " is-muted"}`}>{f.caption || (f.bare ? "Table without a figure" : "No caption")}</span>
              {f.label && <span className="st-chip st-mono">{f.label}</span>}
            </span>
            <span className="st-line tnum">{f.line}</span>
          </button>
        );
      }}
    />
  );
}

export function TodosList({ todos, filter }: { todos: TodoInfo[]; filter: string }) {
  const q = filter.trim().toLowerCase();
  const shown = todos.filter((t) => match(q, t.text, t.tag));
  return (
    <FileGroups
      items={shown}
      empty={todos.length ? <>Nothing matches “{filter}”.</> : <>No open notes. Comments like <code>// TODO: …</code> or <code>FIXME</code> show up here.</>}
      render={(t) => (
        <button key={t.offset} type="button" className="st-item st-item--todo" onClick={() => jumpTo(t)}>
          <span className={`st-tag st-tag--${t.tag.toLowerCase()}`}>{t.tag}</span>
          <span className={`st-title${t.text ? "" : " is-muted"}`}>{t.text || "(no text)"}</span>
          <span className="st-line tnum">{t.line}</span>
        </button>
      )}
    />
  );
}
