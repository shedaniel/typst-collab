import { usePhone } from "~/lib/useMedia";
import { useLongPress } from "~/lib/useLongPress";
import { FileSearch } from "lucide-react";
import { useRef, useState } from "react";
import { X } from "lucide-react";
import { basename, dirname } from "@typst-collab/shared";
import { ContextMenu } from "~/ui/Menu";
import { Tip } from "~/ui/Tooltip";
import { useWorkspace } from "~/features/workspace/store";
import { FileIcon } from "~/features/files/fileIcons";
import { useDiagnostics } from "~/features/problems/store";
import { useMemo } from "react";

function tabDesc(path: string, main: boolean, preview: boolean, sev?: "error" | "warning") {
  return [main ? "Main file" : "", sev === "error" ? "Has errors" : sev === "warning" ? "Has warnings" : "", preview ? "Preview tab: double-click to keep it open" : ""].filter(Boolean).join(" · ") || undefined;
}

export function EditorTabs({ mainFile }: { mainFile: string }) {
  const { tabs, active, open, close, closeOthers, previewTab, moveTab } = useWorkspace();
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const diagnostics = useDiagnostics();
  const [menu, setMenu] = useState<{ x: number; y: number; path: string } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const phone = usePhone();
  const setQuickOpen = useWorkspace((s) => s.setQuickOpen);
  const pressPath = useRef("");
  const press = useLongPress((p) => { if (pressPath.current) setMenu({ x: p.x, y: p.y, path: pressPath.current }); });
  const sev = useMemo(() => {
    const m = new Map<string, "error" | "warning">();
    for (const d of diagnostics) if (d.file && m.get(d.file) !== "error") m.set(d.file, d.severity);
    return m;
  }, [diagnostics]);

  if (tabs.length === 0) return <div className="tabs tabs--empty" />;
  const switcher = phone ? <button type="button" className="tabs__switch" aria-label="Switch file" onClick={() => setQuickOpen("files")}><FileSearch size={17} /></button> : null;
  const dupes = new Set(tabs.map(basename).filter((n, i, a) => a.indexOf(n) !== i));

  const onKeyDown = (e: React.KeyboardEvent) => {
    const i = tabs.indexOf(active ?? "");
    if (e.key === "ArrowRight") { e.preventDefault(); const t = tabs[(i + 1) % tabs.length]; if (t) open(t); }
    if (e.key === "ArrowLeft") { e.preventDefault(); const t = tabs[(i - 1 + tabs.length) % tabs.length]; if (t) open(t); }
  };

  return (
    <div className="tabs" role="tablist" aria-label="Open files" ref={listRef} onKeyDown={onKeyDown} onWheel={(e) => { if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && listRef.current) listRef.current.scrollLeft += e.deltaY; }}>
      {switcher}
      {tabs.map((path) => {
        const isActive = path === active;
        const s = sev.get(path);
        return (
          <Tip key={path} label={path} desc={tabDesc(path, path === mainFile, path === previewTab, sev.get(path))}>
          {/* the tab and its close button are SIBLINGS: interactive controls are never nested (the wrapper only carries the look and the drag) */}
          <div
            className={`tab${isActive ? " is-active" : ""}${path === previewTab ? " is-preview" : ""}${over === path && dragging !== path ? " is-over" : ""}`}
            draggable
            onDragStart={(e) => { setDragging(path); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", path); }}
            onDragOver={(e) => { if (dragging) { e.preventDefault(); setOver(path); } }}
            onDragLeave={() => setOver((o) => (o === path ? null : o))}
            onDrop={(e) => { e.preventDefault(); if (dragging) moveTab(dragging, path); setDragging(null); setOver(null); }}
            onDragEnd={() => { setDragging(null); setOver(null); }}
            onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); close(path); } }}
            onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, path }); }}
            {...press} onPointerDown={(e) => { pressPath.current = path; press.onPointerDown(e); }}
            ref={(el) => { if (isActive && el) el.scrollIntoView({ block: "nearest", inline: "nearest" }); }}
          >
            <div
              role="tab" aria-selected={isActive} aria-keyshortcuts="Delete" tabIndex={isActive ? 0 : -1} className="tab__btn"
              onClick={() => open(path, { pin: path === previewTab ? false : true })}
              onDoubleClick={() => open(path, { pin: true })}
              onKeyDown={(e) => { if (e.key === "Delete") { e.preventDefault(); close(path); } }}
            >
              <FileIcon path={path} />
              <span className="tab__name">{basename(path)}{dupes.has(basename(path)) && dirname(path) && <span className="tab__dir"> {dirname(path)}</span>}</span>
              {path === mainFile && <span className="tab__main" title="Main file" aria-label="Main file" />}
              {s && <span className={`trow__diag trow__diag--${s}`} role="img" aria-label={s === "error" ? "Has errors" : "Has warnings"} />}
            </div>
            {/* a mouse affordance: a tablist may only contain tabs, so assistive technology closes a tab with Delete (aria-keyshortcuts below) or the context menu */}
            <button type="button" className="tab__close" aria-hidden="true" tabIndex={-1} title={`Close ${basename(path)}`} onClick={() => close(path)}><X size={13} /></button>
          </div>
          </Tip>
        );
      })}
      <ContextMenu
        point={menu ? { x: menu.x, y: menu.y } : null} onClose={() => setMenu(null)}
        items={menu ? [
          { id: "close", label: "Close", onSelect: () => close(menu.path) },
          { id: "others", label: "Close others", disabled: tabs.length < 2, onSelect: () => closeOthers(menu.path) },
          { id: "copy", label: "Copy path", onSelect: () => void navigator.clipboard?.writeText(menu.path) },
        ] : []}
      />
    </div>
  );
}
