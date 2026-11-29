import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { FileUp, Info, Plus, Search } from "lucide-react";
import type { ProjectSummary } from "@typst-collab/shared";
import { Wordmark } from "~/app/Logo";
import { ThemeMenu } from "~/app/ThemeMenu";
import { IdentityMenu } from "~/app/IdentityMenu";
import { api, errorMessage } from "~/lib/api";
import { useAsync } from "~/lib/useAsync";
import { toast } from "~/lib/toasts";
import { Tip } from "~/ui/Tooltip";
import { AboutDialog } from "~/features/about/AboutDialog";
import { useAuth, isAdmin } from "~/lib/auth";
import { splitProjects, type HomeProject, type HomeTab } from "~/features/auth/projectAuth";
import { ProjectRow } from "./ProjectRow";
import { NewProjectDialog } from "./NewProjectDialog";
import { EmptyProjects } from "./EmptyProjects";
import "./home.css";

type Sort = "recent" | "name" | "created";

export function HomePage() {
  const navigate = useNavigate();
  const projects = useAsync(() => api.projects(), []);
  const accounts = useAuth((s) => s.mode === "accounts");
  const me = useAuth((s) => s.me?.user);
  const [params, setParams] = useSearchParams();
  const admin = accounts && isAdmin();
  const tab: HomeTab = (params.get("tab") === "shared" ? "shared" : params.get("tab") === "all" && admin ? "all" : "mine");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>("recent");
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [about, setAbout] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => { document.title = "Projects · Typst Collab"; }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName;
      if (e.key === "/" && tag !== "INPUT" && tag !== "TEXTAREA" && !(e.target as HTMLElement).isContentEditable) { e.preventDefault(); searchRef.current?.focus(); }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setCreating(true); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // accounts mode: the three lists of the signed-in user (none mode: one list, as always)
  const split = useMemo(() => (accounts && me ? splitProjects((projects.data ?? []) as HomeProject[], me.id) : null), [accounts, me, projects.data]);
  const tabList: HomeProject[] = useMemo(() => {
    const all = (projects.data ?? []) as HomeProject[];
    if (!split) return all;
    return tab === "shared" ? split.shared : tab === "all" ? all : split.mine;
  }, [split, tab, projects.data]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = tabList.filter((p) => !q || p.name.toLowerCase().includes(q));
    return [...list].sort((a, b) =>
      sort === "name" ? a.name.localeCompare(b.name) : sort === "created" ? b.createdAt - a.createdAt : b.updatedAt - a.updatedAt);
  }, [tabList, query, sort]);

  const importZip = async (file: File) => {
    if (!/\.zip$/i.test(file.name)) { toast.error("That is not a ZIP file", "Export a project as ZIP and import it again."); return; }
    setImporting(true);
    try {
      const p = await api.importZip(file, file.name.replace(/\.zip$/i, ""));
      toast.success(`Imported “${p.name}”`);
      navigate(`/p/${p.id}`);
    } catch (e) {
      toast.error("Import failed", errorMessage(e));
    } finally {
      setImporting(false);
    }
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const f = e.dataTransfer.files[0];
    if (f) void importZip(f);
  };

  const replace = (p: ProjectSummary) => projects.set((list) => (list ?? []).map((x) => (x.id === p.id ? p : x)));
  const drop = (id: string) => projects.set((list) => (list ?? []).filter((x) => x.id !== id));

  return (
    <div
      className={`home${dragging ? " is-dragging" : ""}`}
      onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDragging(true); } }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDragging(false); }}
      onDrop={onDrop}
    >
      <header className="home__bar">
        <Link to="/" className="home__brand" aria-label="Typst Collab"><Wordmark /></Link>
        <div className="home__bar-actions">
          <Tip label="About Typst Collab"><button type="button" className="icon-btn" aria-label="About Typst Collab" aria-haspopup="dialog" onClick={() => setAbout(true)}><Info size={16} /></button></Tip>
          <ThemeMenu />
          <IdentityMenu />
        </div>
      </header>

      <main className="home__main">
        <div className="home__head">
          <div>
            <h1 className="home__title">Projects</h1>
            <p className="home__sub">
              {projects.data?.length === 0 ? "No documents yet. Everything you create is open to everyone on this network." : projects.data ? `${projects.data.length} ${projects.data.length === 1 ? "document" : "documents"}, open to everyone on this network` : " "}
            </p>
          </div>
          <div className="home__cta">
            <input ref={fileRef} type="file" accept=".zip,application/zip" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void importZip(f); e.target.value = ""; }} />
            <button type="button" className={`btn${importing ? " is-busy" : ""}`} onClick={() => fileRef.current?.click()} disabled={importing}>
              <FileUp size={15} /> Import ZIP
            </button>
            <button type="button" className="btn btn--primary" onClick={() => setCreating(true)}>
              <Plus size={15} /> New project
            </button>
          </div>
        </div>

        {accounts && (
          <div className="home__tabs" role="tablist" aria-label="Project lists">
            {([["mine", "My projects", split?.mine.length], ["shared", "Shared with me", split?.shared.length], ...(admin ? [["all", "All projects", projects.data?.length]] : [])] as [HomeTab, string, number | undefined][]).map(([k, label, n]) => (
              <button key={k} type="button" role="tab" id={`tab-${k}`} aria-selected={tab === k} aria-controls="home-list" onClick={() => setParams(k === "mine" ? {} : { tab: k }, { replace: true })}>
                {label}{n != null && projects.data && <span className="home__tabn tnum">{n}</span>}
              </button>
            ))}
          </div>
        )}

        {tabList.length !== 0 && <div className="home__tools" role="search">
          <label className="home__search">
            <Search size={15} aria-hidden="true" />
            <input ref={searchRef} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a project" aria-label="Search projects" spellCheck={false} />
          </label>
          <div className="segmented" role="group" aria-label="Sort projects">
            {([["recent", "Recent"], ["name", "Name"], ["created", "Created"]] as [Sort, string][]).map(([k, label]) => (
              <button key={k} type="button" aria-pressed={sort === k} onClick={() => setSort(k)}>{label}</button>
            ))}
          </div>
        </div>}

        {projects.loading && !projects.data ? (
          <div className="home__list" aria-busy="true" aria-label="Loading projects">
            {[0, 1, 2, 3].map((i) => <div key={i} className="skeleton home__skel" style={{ opacity: 1 - i * 0.2 }} />)}
          </div>
        ) : projects.error && !projects.data ? (
          <div className="home__error" role="alert">
            <h2>Can’t load your projects</h2>
            <p>{projects.error.message}</p>
            <button type="button" className="btn" onClick={projects.reload}>Try again</button>
          </div>
        ) : tabList.length === 0 && accounts && tab !== "mine" ? (
          <p className="home__none">{tab === "shared" ? "Nothing has been shared with you yet. When someone adds you to a project it appears here." : "There are no projects on this instance yet."}</p>
        ) : tabList.length === 0 ? (
          <EmptyProjects onCreate={() => setCreating(true)} onPickTemplate={(id) => navigate(`/?template=${id}`)} />
        ) : visible.length === 0 ? (
          <p className="home__none">Nothing called “{query}”. <button type="button" className="link-btn" onClick={() => setQuery("")}>Clear the search</button></p>
        ) : (
          // the tab panel is a wrapper: a list that is itself given role=tabpanel loses its list semantics (its <li> would have no list parent)
          <div id="home-list" role={accounts ? "tabpanel" : undefined} aria-labelledby={accounts ? `tab-${tab}` : undefined}>
            <ol className="home__list">
              {visible.map((p) => <ProjectRow key={p.id} project={p} onChange={replace} onDeleted={drop} />)}
            </ol>
          </div>
        )}
      </main>

      <NewProjectDialog open={creating} onClose={() => setCreating(false)} />
      <AboutDialog open={about} onClose={() => setAbout(false)} />
      {dragging && <div className="home__drop" aria-hidden="true"><div><FileUp size={28} /><p>Drop a ZIP to import it as a project</p></div></div>}
    </div>
  );
}
