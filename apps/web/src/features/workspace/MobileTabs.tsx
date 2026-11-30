import { useCallback, useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { BookMarked, Command, Eye, FolderTree, ListTree, MessageSquare, MoreHorizontal, Pencil, ScanSearch, Search, TriangleAlert } from "lucide-react";
import { Popover } from "~/ui/Popover";
import { useUi, type SidebarTab } from "~/lib/uiStore";
import { useDiagnostics } from "~/features/problems/store";
import { useWorkspace } from "./store";
import { useCan } from "~/features/auth/access";
import { loadAiConfig, useAiCheck } from "~/features/aicheck/store";

export type MobileView = "files" | "editor" | "preview";
const useView = create<{ view: MobileView }>(() => ({ view: "editor" }));
let listening = false;

/**
 * The phone workspace shows one full-screen view at a time. Leaving the editor pushes a history entry, so the Android back button and
 * the iOS swipe-back step back to the editor instead of leaving the project.
 */
export function useMobileViews() {
  const view = useView((s) => s.view);
  useEffect(() => {
    if (listening) return;
    listening = true;
    const onPop = () => { const st = history.state as { __view?: MobileView } | null; useView.setState({ view: st?.__view ?? "editor" }); };
    window.addEventListener("popstate", onPop);
    return () => { window.removeEventListener("popstate", onPop); listening = false; };
  }, []);
  const go = useCallback((v: MobileView) => {
    const cur = useView.getState().view;
    if (v === cur) return;
    const st = (history.state ?? {}) as { __view?: MobileView; __sheet?: string };
    try {
      if (v === "editor") { if (st.__view && !st.__sheet) { history.back(); return; } }
      else if (cur === "editor") history.pushState({ ...st, __view: v }, "");
      else history.replaceState({ ...st, __view: v }, "");
    } catch { /* history unavailable: just switch */ }
    useView.setState({ view: v });
  }, []);
  return { view, go };
}

/**
 * "AI check" from the More sheet. Closing a sheet and leaving the Files view both step through browser history, so each waits for the
 * one before (opening the panel at once would be undone by the pending pop): sheet closes, then the editor view, then the panel.
 */
function openAiCheck(view: MobileView, onView: (v: MobileView) => void, closeMore: () => void) {
  closeMore();
  const open = () => { if (useView.getState().view !== "editor") useView.setState({ view: "editor" }); useAiCheck.getState().setOpen(true); };
  if (view === "editor") { window.setTimeout(open, 0); return; }
  window.setTimeout(() => { onView("editor"); window.setTimeout(open, 350); }, 350);
}

const MORE: { id: SidebarTab; label: string; icon: typeof Search }[] = [
  { id: "outline", label: "Outline", icon: ListTree }, { id: "search", label: "Search", icon: Search },
  { id: "comments", label: "Comments", icon: MessageSquare }, { id: "bibliography", label: "Bibliography", icon: BookMarked },
];

/** Files, Editor, Preview and a "More" sheet (Outline, Search, Comments, Bibliography, Problems, commands). Sits under the status bar. */
export function MobileTabs({ view, onView }: { view: MobileView; onView(v: MobileView): void }) {
  const set = useUi((s) => s.set);
  const sidebarTab = useUi((s) => s.sidebarTab);
  const setQuick = useWorkspace((s) => s.setQuickOpen);
  const problems = useDiagnostics().length;
  const [more, setMore] = useState(false);
  const aiInfo = useAiCheck((s) => s.info);
  const { canEdit } = useCan();
  const aiCheck = !!aiInfo && canEdit;
  useEffect(() => { void loadAiConfig(); }, []);
  const moreRef = useRef<HTMLButtonElement>(null);
  const tab = (id: MobileView, label: string, Icon: typeof Pencil, on?: () => void) => (
    <button type="button" role="tab" aria-selected={view === id && !more} className="mtab" onClick={() => { on?.(); onView(id); }}><Icon size={20} aria-hidden="true" /><span>{label}</span></button>
  );
  const pick = (id: SidebarTab) => { set("sidebarTab", id); onView("files"); setMore(false); };
  return (
    <nav className="mtabs" role="tablist" aria-label="Project views">
      {tab("files", "Files", FolderTree, () => { if (view !== "files") set("sidebarTab", MORE.some((m) => m.id === sidebarTab) ? sidebarTab : "files"); })}
      {tab("editor", "Editor", Pencil)}
      {tab("preview", "Preview", Eye)}
      <button ref={moreRef} type="button" className="mtab" aria-haspopup="dialog" aria-expanded={more} onClick={() => setMore((m) => !m)}><MoreHorizontal size={20} aria-hidden="true" /><span>More</span>{problems > 0 && <i className="mtab__dot" aria-hidden="true" />}</button>
      <Popover open={more} onClose={() => setMore(false)} anchor={moreRef} placement="top-start" label="More views" className="msheet">
        <ul className="msheet__list">
          {MORE.map(({ id, label, icon: Icon }) => <li key={id}><button type="button" onClick={() => pick(id)}><Icon size={18} aria-hidden="true" />{label}</button></li>)}
          <li><button type="button" onClick={() => { set("panelOpen", true); setMore(false); onView("editor"); }}><TriangleAlert size={18} aria-hidden="true" />Problems{problems > 0 && <b className="tnum">{problems}</b>}</button></li>
          {aiCheck && <li><button type="button" onClick={() => openAiCheck(view, onView, () => setMore(false))}><ScanSearch size={18} aria-hidden="true" />AI check</button></li>}
          <li><button type="button" onClick={() => { setMore(false); setQuick("commands"); }}><Command size={18} aria-hidden="true" />Command palette</button></li>
        </ul>
      </Popover>
    </nav>
  );
}
