import { useEffect, useMemo, useRef, useState } from "react";
import { Command, CornerDownLeft, Hash } from "lucide-react";
import { basename, dirname, type TreeEntry } from "@typst-collab/shared";
import type { CollabSession } from "~/features/collab/session";
import { useMainFile, useProjectEntries } from "~/features/collab/hooks";
import { useWorkspace } from "~/features/workspace/store";
import { FileIcon } from "~/features/files/fileIcons";
import { useLsp } from "~/features/editor/lsp/store";
import { editorBridge } from "~/features/editor/bridge";
import { formatShortcut } from "~/lib/platform";
import { buildCommands } from "./commands";
import { fuzzyScore, highlight } from "./fuzzy";
import "./palette.css";

interface Item { key: string; label: string; detail?: string; group?: string; shortcut?: string; icon: React.ReactNode; positions: number[]; run(): void }

interface Props { session: CollabSession; projectId: string; projectName: string }

type Mode = "files" | "commands" | "symbols";

/** One input, three modes: files (default), `>` commands, `@` symbols in this file. Opened by Cmd-P / Cmd-K. */
export function QuickOpen({ session, projectId, projectName }: Props) {
  const mode0 = useWorkspace((s) => s.quickOpen);
  const setQuick = useWorkspace((s) => s.setQuickOpen);
  const open = useWorkspace((s) => s.open);
  const goto = useWorkspace((s) => s.goto);
  const active = useWorkspace((s) => s.active);
  const entries = useProjectEntries(session);
  const mainFile = useMainFile(session);
  const outline = useLsp((s) => s.outline);
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [sel, setSel] = useState(0);
  const recent = useWorkspace((s) => s.recent);

  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (mode0 && !d.open) { setQuery(mode0 === "commands" ? ">" : mode0 === "symbols" ? "@" : ""); setSel(0); d.showModal(); requestAnimationFrame(() => input.current?.focus()); }
    if (!mode0 && d.open) d.close();
  }, [mode0]);

  const mode: Mode = query.startsWith(">") ? "commands" : query.startsWith("@") ? "symbols" : "files";
  const q = mode === "files" ? query : query.slice(1).trim();

  const close = () => { setQuick(null); requestAnimationFrame(() => editorBridge.focus()); };

  const items = useMemo<Item[]>(() => {
    if (!mode0) return [];
    if (mode === "commands") {
      const cmds = buildCommands({ projectId, projectName, session, mainFile });
      const scored = cmds.map((c) => ({ c, m: fuzzyScore(q, `${c.group} ${c.label} ${c.keywords ?? ""}`) })).filter((x) => x.m);
      const out = (q ? scored.sort((a, b) => b.m!.score - a.m!.score) : scored).slice(0, 60);
      return out.map(({ c }) => {
        const ls = fuzzyScore(q, c.label);
        return { key: c.id, label: c.label, group: c.group, shortcut: c.shortcut, icon: <Command size={14} />, positions: ls?.positions ?? [], run: c.run };
      });
    }
    if (mode === "symbols") {
      if (!active) return [];
      return outline.map((o, i) => ({ o, i, m: fuzzyScore(q, o.name) })).filter((x) => x.m).slice(0, 80).map(({ o, i, m }) => ({
        key: `${i}`, label: o.name, detail: `line ${o.line}`, icon: <Hash size={14} />, positions: m!.positions, run: () => goto({ path: active, line: o.line, column: o.column }),
      }));
    }
    const files = entries.filter((e: TreeEntry) => e.type !== "dir");
    const scored = files.map((e) => ({ e, m: fuzzyScore(q, e.path) })).filter((x) => x.m);
    const recency = (p: string) => { const i = recent.indexOf(p); return i < 0 ? 99 : i; };
    scored.sort((a, b) => (q ? b.m!.score - a.m!.score : recency(a.e.path) - recency(b.e.path)) || a.e.path.localeCompare(b.e.path));
    return scored.slice(0, 80).map(({ e, m }) => ({
      key: e.path, label: basename(e.path), detail: dirname(e.path) || undefined, icon: <FileIcon path={e.path} />,
      positions: (m?.positions ?? []).map((p) => p - e.path.lastIndexOf("/") - 1).filter((p) => p >= 0), run: () => open(e.path, { pin: true }),
    }));
  }, [mode0, mode, q, entries, projectId, projectName, session, mainFile, outline, active, goto, open, recent]);

  useEffect(() => setSel(0), [query]);
  useEffect(() => { list.current?.querySelector<HTMLElement>(`[data-i="${sel}"]`)?.scrollIntoView({ block: "nearest" }); }, [sel]);

  const run = (it: Item | undefined) => { if (!it) return; close(); requestAnimationFrame(() => it.run()); };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(items.length - 1, s + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
    else if (e.key === "Enter") { e.preventDefault(); run(items[sel]); }
    else if (e.key === "Backspace" && query === ">") setQuery("");
  };

  const placeholder = mode === "commands" ? "Run a command" : mode === "symbols" ? "Jump to a heading or definition" : "Go to file…  (type > for commands, @ for symbols)";

  return (
    <dialog ref={dialog} className="qo" aria-label="Quick open" onClose={() => setQuick(null)} onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      {mode0 && (
        <div className="qo__panel" onKeyDown={onKeyDown}>
          <div className="qo__field">
            <span className="qo__mode" aria-hidden="true">{mode === "commands" ? <Command size={15} /> : mode === "symbols" ? <Hash size={15} /> : <FileIcon path="x.typ" />}</span>
            <input ref={input} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={placeholder} spellCheck={false} role="combobox" aria-expanded="true" aria-controls="qo-list" aria-activedescendant={`qo-${sel}`} aria-label="Search" />
          </div>
          <div id="qo-list" ref={list} className="qo__list" role="listbox">
            {items.length === 0 && <div className="qo__empty">{mode === "symbols" && !active ? "Open a file first." : `Nothing matches “${q}”.`}</div>}
            {items.map((it, i) => (
              <div key={it.key} id={`qo-${i}`} data-i={i} role="option" aria-selected={i === sel} className={`qo__item${i === sel ? " is-sel" : ""}`} onPointerMove={() => setSel(i)} onClick={() => run(it)}>
                <span className="qo__icon">{it.icon}</span>
                <span className="qo__label">{highlight(it.label, it.positions).map((p, k) => typeof p === "string" ? p : <mark key={k}>{p.m}</mark>)}</span>
                {it.detail && <span className="qo__detail">{it.detail}</span>}
                {it.group && <span className="qo__group">{it.group}</span>}
                {it.shortcut && <kbd className="kbd">{formatShortcut(it.shortcut)}</kbd>}
                {i === sel && !it.shortcut && <CornerDownLeft size={13} className="qo__enter" aria-hidden="true" />}
              </div>
            ))}
          </div>
        </div>
      )}
    </dialog>
  );
}
