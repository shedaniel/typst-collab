import { BookMarked, FolderTree, ListTree, MessageSquare, Search } from "lucide-react";
import type { ProjectSummary } from "@typst-collab/shared";
import type { CollabSession } from "~/features/collab/session";
import { useCollaborators, useConnection, useMainFile, useProjectEntries } from "~/features/collab/hooks";
import { FileTree } from "~/features/files/FileTree";
import { FontsSection } from "~/features/files/FontsSection";
import { ProjectSearch } from "~/features/search/ProjectSearch";
import { StructurePanel } from "~/features/structure/StructurePanel";
import { UploadTray } from "~/features/files/UploadTray";
import { CommentsPanel, OpenThreadCount } from "~/features/comments/CommentsPanel";
import { BibliographyPanel } from "~/features/bibliography/BibliographyPanel";
import { useUi, type SidebarTab } from "~/lib/uiStore";
import { Tip } from "~/ui/Tooltip";
import { ErrorBoundary } from "~/app/ErrorBoundary";

const TABS: { id: SidebarTab; label: string; icon: typeof Search; shortcut?: string }[] = [
  { id: "files", label: "Files", icon: FolderTree },
  { id: "search", label: "Search", icon: Search, shortcut: "Mod-Shift-f" },
  { id: "outline", label: "Outline", icon: ListTree },
  { id: "comments", label: "Comments", icon: MessageSquare },
  { id: "bibliography", label: "Bibliography", icon: BookMarked },
];

export function Sidebar({ project, session }: { project: ProjectSummary; session: CollabSession }) {
  const tab = useUi((s) => s.sidebarTab);
  const setUi = useUi((s) => s.set);
  const entries = useProjectEntries(session);
  const mainFile = useMainFile(session);
  const people = useCollaborators(session);
  const { synced } = useConnection(session);

  return (
    <aside className="sidebar" aria-label="Project sidebar">
      <div className="sidebar__tabs segmented" role="tablist" aria-label="Sidebar view">
        {TABS.map(({ id, label, icon: Icon, shortcut }) => (
          <Tip key={id} label={label} shortcut={shortcut}>
            <button type="button" role="tab" aria-selected={tab === id} aria-label={label} onClick={() => setUi("sidebarTab", id)}><Icon size={15} /><span>{label}</span>{id === "comments" && <OpenThreadCount session={session} />}</button>
          </Tip>
        ))}
      </div>
      <ErrorBoundary scope="This panel">
        {tab === "files" && (
          <>
            <FileTree projectId={project.id} entries={entries} mainFile={mainFile} collaborators={people} loading={!synced && entries.length === 0} />
            <FontsSection projectId={project.id} entries={entries} />
          </>
        )}
        {tab === "search" && <ProjectSearch session={session} />}
        {tab === "outline" && <StructurePanel />}
        {tab === "comments" && <CommentsPanel session={session} />}
        {tab === "bibliography" && <BibliographyPanel />}
      </ErrorBoundary>
      <UploadTray />
    </aside>
  );
}
