import { useLongPress } from "~/lib/useLongPress";
import { useCallback, useMemo, useRef, useState } from "react";
import { ChevronRight, FilePlus2, FolderPlus, Star, Upload } from "lucide-react";
import { basename, dirname, isTypstPath, type TreeEntry } from "@typst-collab/shared";
import { Avatar } from "~/ui/Avatar";
import { ContextMenu, type MenuItem } from "~/ui/Menu";
import { Tip } from "~/ui/Tooltip";
import { buildTree, type TreeNode } from "~/lib/tree";
import { assetUrl } from "~/lib/api";
import { downloadUrl } from "~/lib/download";
import { useWorkspace } from "~/features/workspace/store";
import type { Collaborator } from "~/features/collab/hooks";
import { useDiagnostics } from "~/features/problems/store";
import { FileIcon } from "./fileIcons";
import { FileCard } from "./FileCard";
import { HoverCard } from "~/ui/HoverCard";
import { noteReadOnly, useCan } from "~/features/auth/access";
import { MissingMark } from "~/features/assets/MissingMark";
import { reuploadAsset, useMissingAssets } from "~/features/assets/missing";
import { NameInput } from "./NameInput";
import { collectDropped } from "./dropFiles";
import { createFile, createFolder, createNote, deletePath, deletePaths, movePath, movePaths, renamePath, setMainFile, validateName } from "./fileOps";
import { uploadFiles } from "./uploads";

interface Props {
  projectId: string;
  entries: TreeEntry[];
  mainFile: string;
  collaborators: Collaborator[];
  /** The project has not synced yet: an empty tree means "not here yet", not "no files". */
  loading?: boolean;
}

type Editing = { mode: "rename"; path: string } | { mode: "file" | "folder"; parent: string } | null;
interface Row { node: TreeNode; depth: number }

const DRAG_TYPE = "application/x-typst-collab-path";

export function FileTree({ projectId, entries, mainFile, collaborators, loading = false }: Props) {
  const can = useCan();
  const { active, collapsed, open, toggleDir } = useWorkspace();
  const [editing, setEditing] = useState<Editing>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; node: TreeNode | null } | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  const filePick = useRef<HTMLInputElement>(null);
  const uploadDir = useRef("");

  const creating = editing && editing.mode !== "rename" ? editing : null;
  const tree = useMemo(() => buildTree(entries), [entries]);
  const allPaths = useMemo(() => new Set(entries.map((e) => e.path)), [entries]);
  const diagnostics = useDiagnostics();
  const errorFiles = useMemo(() => {
    const m = new Map<string, "error" | "warning">();
    for (const d of diagnostics) if (d.file && m.get(d.file) !== "error") m.set(d.file, d.severity);
    return m;
  }, [diagnostics]);

  const here = useMemo(() => {
    const m = new Map<string, Collaborator[]>();
    for (const c of collaborators) if (c.file && !c.isSelf) m.set(c.file, [...(m.get(c.file) ?? []), c]);
    return m;
  }, [collaborators]);

  const rows = useMemo(() => {
    const out: Row[] = [];
    const walk = (nodes: TreeNode[], depth: number) => {
      for (const n of nodes) {
        out.push({ node: n, depth });
        if (n.kind === "dir" && !collapsed.has(n.path)) walk(n.children, depth + 1);
      }
    };
    walk(tree, 0);
    return out;
  }, [tree, collapsed]);

  const siblingsOf = useCallback(() => allPaths, [allPaths]);

  // multi-select: Cmd/Ctrl-click toggles, Shift-click selects a range; a plain click clears it and opens as before
  const [sel, setSel] = useState<Set<string>>(new Set());
  const anchor = useRef<string | null>(null);
  const activate = (n: TreeNode, e?: React.MouseEvent) => {
    setFocused(n.path);
    if (e && (e.metaKey || e.ctrlKey)) {
      setSel((s) => { const next = new Set(s); if (!next.delete(n.path)) next.add(n.path); return next; });
      anchor.current = n.path;
      return;
    }
    if (e?.shiftKey && anchor.current) {
      const a = rows.findIndex((r) => r.node.path === anchor.current), b = rows.findIndex((r) => r.node.path === n.path);
      if (a >= 0 && b >= 0) { setSel(new Set(rows.slice(Math.min(a, b), Math.max(a, b) + 1).map((r) => r.node.path))); return; }
    }
    setSel(new Set());
    anchor.current = n.path;
    if (n.kind === "dir") toggleDir(n.path); else open(n.path);
  };

  const startCreate = (mode: "file" | "folder", parent: string) => {
    if (parent && collapsed.has(parent)) toggleDir(parent);
    setEditing({ mode, parent });
  };

  const pickUpload = (dir: string) => { uploadDir.current = dir; filePick.current?.click(); };

  const doUpload = async (files: { file: File; relPath: string }[], dir: string) => {
    const taken = new Set(allPaths);
    const written = await uploadFiles(projectId, files.map(({ file, relPath }) => ({ file, path: dir ? `${dir}/${relPath}` : relPath })), taken);
    const first = written.find((p) => /\.typ$/.test(p));
    if (first) open(first);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (editing) return;
    const idx = rows.findIndex((r) => r.node.path === focused);
    const cur = rows[idx]?.node;
    const focusRow = (i: number) => {
      const r = rows[Math.max(0, Math.min(rows.length - 1, i))];
      if (r) { setFocused(r.node.path); treeRef.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(r.node.path)}"]`)?.focus(); }
    };
    switch (e.key) {
      case "ArrowDown": e.preventDefault(); focusRow(idx + 1); break;
      case "ArrowUp": e.preventDefault(); focusRow(idx - 1); break;
      case "Home": e.preventDefault(); focusRow(0); break;
      case "End": e.preventDefault(); focusRow(rows.length - 1); break;
      case "ArrowRight": if (cur?.kind === "dir") { e.preventDefault(); if (collapsed.has(cur.path)) toggleDir(cur.path); else focusRow(idx + 1); } break;
      case "ArrowLeft":
        if (cur?.kind === "dir" && !collapsed.has(cur.path)) { e.preventDefault(); toggleDir(cur.path); }
        else if (cur) { e.preventDefault(); const p = dirname(cur.path); const pi = rows.findIndex((r) => r.node.path === p); if (pi >= 0) focusRow(pi); }
        break;
      case "Enter": if (cur) { e.preventDefault(); activate(cur); } break;
      case "F2": if (cur && can.canEdit) { e.preventDefault(); setEditing({ mode: "rename", path: cur.path }); } break;
      case "Delete": case "Backspace": if (cur && can.canEdit && (e.key === "Delete" || e.metaKey)) { e.preventDefault(); if (sel.size > 1 && sel.has(cur.path)) void deletePaths(projectId, [...sel]); else void deletePath(projectId, cur.path, cur.kind === "dir"); } break;
      case "Escape": if (sel.size) { setSel(new Set()); } break;
    }
  };

  const press = useLongPress((p) => { const n = pressNode.current; if (n) { setFocused(n.path); setMenu({ x: p.x, y: p.y, node: n }); } });
  const pressNode = useRef<TreeNode | null>(null);
  const rowPress = (n: TreeNode) => ({ ...press, onPointerDown: (e: React.PointerEvent) => { pressNode.current = n; press.onPointerDown(e); } });
  const menuItems = (node: TreeNode | null): MenuItem[] => {
    if (node && sel.size > 1 && sel.has(node.path)) {
      return [
        { heading: `${sel.size} items selected` },
        { id: "bulk-root", needs: "edit", label: "Move to project root", onSelect: () => { void movePaths(projectId, [...sel], ""); setSel(new Set()); } },
        { separator: true },
        { id: "bulk-delete", needs: "edit", label: `Delete ${sel.size} items…`, danger: true, onSelect: () => { void deletePaths(projectId, [...sel]); setSel(new Set()); } },
        { id: "bulk-clear", label: "Clear selection", onSelect: () => setSel(new Set()) },
      ];
    }
    const dir = node ? (node.kind === "dir" ? node.path : dirname(node.path)) : "";
    const items: MenuItem[] = [
      { id: "new-file", needs: "edit", label: "New file", onSelect: () => startCreate("file", dir), shortcut: undefined },
      { id: "new-note", needs: "edit", label: "New note", hint: "notes.md", onSelect: () => void createNote(projectId, dir, allPaths) },
      { id: "new-folder", needs: "edit", label: "New folder", onSelect: () => startCreate("folder", dir) },
      { id: "upload", needs: "edit", label: "Upload files…", onSelect: () => pickUpload(dir) },
    ];
    if (node) {
      items.push({ separator: true });
      if (node.kind === "file" && isTypstPath(node.path) && node.path !== mainFile) items.push({ id: "main", needs: "manage", label: "Set as main file", icon: <Star size={14} />, onSelect: () => void setMainFile(projectId, node.path) });
      if (node.kind === "asset") {
        const ms = useMissingAssets.getState();
        if (ms.compiled.has(node.path) || ms.server.has(node.path)) items.push({ id: "reupload", needs: "edit", label: "Re-upload…", icon: <Upload size={14} />, onSelect: () => reuploadAsset(projectId, node.path) });
      }
      if (node.kind === "asset") items.push({ id: "download", label: "Download", onSelect: () => downloadUrl(assetUrl(projectId, node.path), basename(node.path)) });
      items.push(
        { id: "copy", label: "Copy path", onSelect: () => void navigator.clipboard?.writeText(node.path) },
        { id: "rename", needs: "edit", label: "Rename", shortcut: "F2", onSelect: () => setEditing({ mode: "rename", path: node.path }) },
        { id: "delete", needs: "edit", label: "Delete…", danger: true, onSelect: () => void deletePath(projectId, node.path, node.kind === "dir") },
      );
    }
    return items;
  };

  const renderEditor = (depth: number, mode: "file" | "folder", parent: string) => (
    <div className="trow trow--editing" style={{ ["--depth" as string]: depth }} role="presentation">
      <span className="trow__chev" />
      {mode === "folder" ? <FolderPlus size={15} className="ficon" /> : <FilePlus2 size={15} className="ficon" />}
      <NameInput
        initial="" placeholder={mode === "file" ? "name.typ, notes.md, todo.txt" : "folder name"}
        validate={(n) => validateName(n, siblingsOf(), parent)}
        onCommit={(n) => { setEditing(null); void (mode === "file" ? createFile(projectId, parent, n) : createFolder(projectId, parent, n)); }}
        onCancel={() => setEditing(null)}
      />
    </div>
  );

  const onDrop = async (e: React.DragEvent, dir: string) => {
    e.preventDefault();
    e.stopPropagation();
    setDropTarget(null);
    if (!can.canEdit) { noteReadOnly("change the files"); return; }
    const internal = e.dataTransfer.getData(DRAG_TYPE);
    if (internal) { const list = internal.startsWith("[") ? (JSON.parse(internal) as string[]) : [internal]; await movePaths(projectId, list, dir); setSel(new Set()); return; }
    if (e.dataTransfer.types.includes("Files")) await doUpload(await collectDropped(e.dataTransfer), dir);
  };

  const dragOver = (e: React.DragEvent, dir: string) => {
    if (!e.dataTransfer.types.includes("Files") && !e.dataTransfer.types.includes(DRAG_TYPE)) return;
    e.preventDefault();
    e.stopPropagation();
    if (!can.canEdit) { e.dataTransfer.dropEffect = "none"; return; }
    e.dataTransfer.dropEffect = e.dataTransfer.types.includes(DRAG_TYPE) ? "move" : "copy";
    setDropTarget(dir);
  };

  return (
    <div className="ftree">
      <div className="ftree__head">
        <h2 className="panel-title">Files</h2>
        <div className="ftree__tools">
          <Tip label="New file"><button type="button" className="icon-btn icon-btn--sm" aria-label="New file" disabled={!can.canEdit} onClick={() => startCreate("file", "")}><FilePlus2 size={15} /></button></Tip>
          <Tip label="New folder"><button type="button" className="icon-btn icon-btn--sm" aria-label="New folder" disabled={!can.canEdit} onClick={() => startCreate("folder", "")}><FolderPlus size={15} /></button></Tip>
          <Tip label="Upload files"><button type="button" className="icon-btn icon-btn--sm" aria-label="Upload files" disabled={!can.canEdit} onClick={() => pickUpload("")}><Upload size={15} /></button></Tip>
        </div>
      </div>
      <input
        ref={filePick} type="file" multiple hidden
        onChange={(e) => { const fs = [...(e.target.files ?? [])]; e.target.value = ""; void doUpload(fs.map((file) => ({ file, relPath: file.name })), uploadDir.current); }}
      />
      <div
        ref={treeRef} role="tree" aria-multiselectable="true" aria-label="Project files" className={`ftree__body${dropTarget === "" ? " is-drop" : ""}`}
        onKeyDown={onKeyDown}
        onContextMenu={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, node: null }); } }}
        onDragOver={(e) => dragOver(e, "")} onDragLeave={(e) => { if (e.currentTarget === e.target) setDropTarget(null); }} onDrop={(e) => void onDrop(e, "")}
      >
        {creating && creating.parent === "" && renderEditor(0, creating.mode, "")}
        {rows.map(({ node, depth }, i) => {
          const isDir = node.kind === "dir";
          const open_ = isDir && !collapsed.has(node.path);
          const isActive = active === node.path;
          const who = here.get(node.path);
          const sev = errorFiles.get(node.path);
          const renaming = editing?.mode === "rename" && editing.path === node.path;
          const creatingHere = creating && isDir && creating.parent === node.path && open_ ? creating : null;
          return (
            <div key={node.path} role="none">
              <HoverCard placement="right-start" content={!isDir && !renaming && node.entry ? <FileCard projectId={projectId} entry={node.entry} isMain={node.path === mainFile} viewers={collaborators.filter((c) => !c.isSelf && c.file === node.path)} /> : null}>
              <div
                role="treeitem" data-path={node.path} aria-level={depth + 1} aria-expanded={isDir ? open_ : undefined} aria-selected={isActive || sel.has(node.path)}
                tabIndex={focused === node.path || (!focused && i === 0) ? 0 : -1}
                className={`trow${isActive ? " is-active" : ""}${sel.has(node.path) ? " is-selected" : ""}${dropTarget === node.path ? " is-drop" : ""}`}
                style={{ ["--depth" as string]: depth }}
                draggable={!renaming && can.canEdit}
                onDragStart={(e) => { e.dataTransfer.setData(DRAG_TYPE, sel.size > 1 && sel.has(node.path) ? JSON.stringify([...sel]) : node.path); e.dataTransfer.effectAllowed = "move"; }}
                onDragOver={(e) => dragOver(e, isDir ? node.path : dirname(node.path))}
                onDrop={(e) => void onDrop(e, isDir ? node.path : dirname(node.path))}
                onClick={(e) => activate(node, e)}
                onDoubleClick={() => { if (node.kind !== "dir") open(node.path, { pin: true }); }}
                onFocus={() => setFocused(node.path)}
                onContextMenu={(e) => { e.preventDefault(); setFocused(node.path); setMenu({ x: e.clientX, y: e.clientY, node }); }}
                {...rowPress(node)}
              >
                <span className={`trow__chev${open_ ? " is-open" : ""}`}>{isDir && <ChevronRight size={13} />}</span>
                {isDir ? <FolderGlyph open={open_} /> : <FileIcon path={node.path} />}
                {renaming ? (
                  <NameInput
                    initial={node.name} selectStem={!isDir}
                    validate={(n) => validateName(n, siblingsOf(), dirname(node.path), node.path)}
                    onCommit={(n) => { setEditing(null); void renamePath(projectId, node.path, dirname(node.path) ? `${dirname(node.path)}/${n}` : n); }}
                    onCancel={() => setEditing(null)}
                  />
                ) : (
                  <span className="trow__name">{node.name}</span>
                )}
                {!renaming && node.kind === "asset" && <MissingMark path={node.path} />}
                {!renaming && node.path === mainFile && <Tip label="Main file: compiled for the preview" side="right"><Star size={11} className="trow__main" aria-label="Main file" /></Tip>}
                {!renaming && sev && <span className={`trow__diag trow__diag--${sev}`} role="img" aria-label={sev === "error" ? "Has errors" : "Has warnings"} />}
                {!renaming && who && (
                  <span className="trow__who" aria-label={`Open for ${who.map((w) => w.user.name).join(", ")}`}>
                    {who.slice(0, 3).map((w) => <Avatar key={w.clientId} identity={w.user} size={14} live />)}
                  </span>
                )}
              </div>
              </HoverCard>
              {creatingHere && renderEditor(depth + 1, creatingHere.mode, node.path)}
            </div>
          );
        })}
        {rows.length === 0 && !editing && loading && (
          <div className="ftree__loading" aria-busy="true" aria-label="Loading files">
            {[62, 48, 70].map((w, i) => <div key={i} className="skeleton" style={{ width: `${w}%` }} />)}
          </div>
        )}
        {rows.length === 0 && !editing && !loading && (
          <div className="ftree__empty">
            <p>No files yet.</p>
            <button type="button" className="btn btn--sm" onClick={() => startCreate("file", "")}>Create main.typ</button>
          </div>
        )}
      </div>
      <ContextMenu items={menu ? menuItems(menu.node) : []} point={menu ? { x: menu.x, y: menu.y } : null} onClose={() => setMenu(null)} />
    </div>
  );
}

function FolderGlyph({ open }: { open: boolean }) {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" className="ficon ficon--dir" aria-hidden="true">
      {open
        ? <path d="M1.8 4.2c0-.7.5-1.2 1.2-1.2h2.9c.4 0 .7.2.9.4l.7.8h4.6c.7 0 1.2.5 1.2 1.2v.9H3.600c-.6 0-1.100.4-1.300 1l-.5 3.300zM2 12.300l1.100-4.900c.1-.5.500-.8 1-.8h10.200c.600 0 .900.500.800 1l-1 4.500c-.1.500-.5.800-1 .8H3c-.5 0-1.100-.2-1-.6z" fill="currentColor" opacity=".85" />
        : <path d="M1.800 4.200c0-.7.500-1.200 1.200-1.200h2.900c.4 0 .7.200.9.400l.7.800H13c.7 0 1.200.500 1.200 1.200v6.600c0 .7-.5 1.200-1.200 1.200H3c-.7 0-1.200-.5-1.200-1.200z" fill="currentColor" opacity=".85" />}
    </svg>
  );
}
