import { useRef, useState } from "react";
import { Image as ImageIcon, ListTodo, ListTree, Search, Table2, Tag, X } from "lucide-react";
import { useSession } from "~/features/collab/hooks";
import { Tip } from "~/ui/Tooltip";
import { useStructure } from "./editorStructure";
import { OutlineTree } from "./OutlineTree";
import { FiguresList, LabelsList, TodosList } from "./ProjectLists";
import { useProjectScan } from "./useProjectScan";
import { NotesOutline } from "~/features/notes/NotesOutline";
import { fileKind } from "~/features/notes/kind";
import { useWorkspace } from "~/features/workspace/store";
import "./structure.css";

type Tab = "outline" | "labels" | "figures" | "tables" | "todos";
const TAB_KEY = "typst-collab:structure-tab";

const TABS: { id: Tab; label: string; icon: typeof Tag; hint: string }[] = [
  { id: "outline", label: "Outline", icon: ListTree, hint: "Headings of this file. Drag to reorder." },
  { id: "labels", label: "Labels", icon: Tag, hint: "Labels in the project and where they are referenced" },
  { id: "figures", label: "Figures", icon: ImageIcon, hint: "Figures with their captions" },
  { id: "tables", label: "Tables", icon: Table2, hint: "Tables, in figures or on their own" },
  { id: "todos", label: "Todos", icon: ListTodo, hint: "TODO, FIXME, XXX and HACK comments" },
];

function loadTab(): Tab {
  try { const v = localStorage.getItem(TAB_KEY); if (TABS.some((t) => t.id === v)) return v as Tab; } catch { /* private mode */ }
  return "outline";
}

/** The sidebar's structure navigator: outline (with section drag and drop), labels, figures, tables and todos. */
export function StructurePanel() {
  const session = useSession();
  const scan = useProjectScan(session);
  const active = useWorkspace((s) => s.active);
  const typstActive = !active || fileKind(active) === "typst";
  const headings = useStructure((s) => s.headings.length);
  const [tab, setTabState] = useState<Tab>(loadTab);
  const [filter, setFilter] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const setTab = (t: Tab) => { setTabState(t); try { localStorage.setItem(TAB_KEY, t); } catch { /* ignore */ } };

  const counts: Record<Tab, number> = {
    outline: typstActive ? headings : 0,
    labels: scan.labels.length,
    figures: scan.figures.filter((f) => !f.bare).length,
    tables: scan.figures.filter((f) => f.kind === "table").length,
    todos: scan.todos.length,
  };

  const onTabKey = (e: React.KeyboardEvent) => {
    const i = TABS.findIndex((t) => t.id === tab);
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const next = TABS[(i + d + TABS.length) % TABS.length]!;
    setTab(next.id);
    (e.currentTarget.querySelector(`[data-tab="${next.id}"]`) as HTMLElement | null)?.focus();
  };

  const placeholder = { outline: "Filter headings", labels: "Filter labels", figures: "Filter captions", tables: "Filter tables", todos: "Filter notes" }[tab];

  return (
    <div className="structure">
      <div className="st-tabs" role="tablist" aria-label="Structure" onKeyDown={onTabKey}>
        {TABS.map(({ id, label, icon: Icon, hint }) => (
          <Tip key={id} label={label} desc={hint}>
            <button type="button" role="tab" data-tab={id} aria-selected={tab === id} tabIndex={tab === id ? 0 : -1} aria-label={`${label} (${counts[id]})`} onClick={() => setTab(id)} className="st-tab">
              <Icon size={14} aria-hidden="true" />
              <span className="st-tab__label">{label}</span>
              {id === "todos" && counts.todos > 0 && <span className="st-tab__dot tnum" aria-hidden="true">{counts.todos}</span>}
            </button>
          </Tip>
        ))}
      </div>
      <div className="st-filter">
        <Search size={13} className="st-filter__icon" aria-hidden="true" />
        <input
          ref={input} className="st-filter__input" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={placeholder} aria-label={placeholder} spellCheck={false}
          onKeyDown={(e) => { if (e.key === "Escape" && filter) { e.stopPropagation(); setFilter(""); } else if (e.key === "ArrowDown") { e.preventDefault(); (e.currentTarget.closest(".structure")?.querySelector(".st-body [tabindex='0'], .st-body button") as HTMLElement | null)?.focus(); } }}
        />
        {filter && <button type="button" className="icon-btn icon-btn--sm" aria-label="Clear filter" onClick={() => { setFilter(""); input.current?.focus(); }}><X size={13} /></button>}
      </div>
      <div className="st-body" role="tabpanel" aria-label={TABS.find((t) => t.id === tab)!.label}>
        {tab === "outline" && (typstActive ? <OutlineTree filter={filter} /> : <NotesOutline filter={filter} />)}
        {tab === "labels" && <LabelsList labels={scan.labels} filter={filter} />}
        {tab === "figures" && <FiguresList figures={scan.figures} filter={filter} />}
        {tab === "tables" && <FiguresList figures={scan.figures} filter={filter} tables />}
        {tab === "todos" && <TodosList todos={scan.todos} filter={filter} />}
      </div>
    </div>
  );
}
