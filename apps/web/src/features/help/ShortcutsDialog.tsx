import { Dialog } from "~/ui/Dialog";
import { formatShortcut } from "~/lib/platform";
import { useWorkspace } from "~/features/workspace/store";
import "./help.css";

const SECTIONS: { title: string; rows: [string, string][] }[] = [
  { title: "Go anywhere", rows: [
    ["Go to file", "Mod-p"], ["Command palette", "Mod-k"], ["Go to symbol in file", "Mod-Shift-o"],
    ["Go to line", "Ctrl-g"], ["Find in project", "Mod-Shift-f"], ["Go to definition", "F12"], ["Find references", "Shift-F12"],
  ] },
  { title: "Write", rows: [
    ["Bold", "Mod-b"], ["Italic", "Mod-i"], ["Inline code", "Mod-e"], ["Inline math", "Mod-Shift-m"], ["Link", "Mod-Shift-k"],
    ["Heading 1–6", "Mod-Alt-1"], ["Deeper / shallower heading", "Mod-]"], ["Toggle comment", "Mod-/"],
  ] },
  { title: "Edit", rows: [
    ["Move line up / down", "Alt-ArrowUp"], ["Move section up / down", "Alt-Shift-ArrowUp"], ["Duplicate line", "Mod-Shift-d"], ["Select next occurrence", "Mod-d"],
    ["Add cursor", "Alt-Click"], ["Expand selection", "Shift-Alt-ArrowRight"], ["Format document", "Shift-Alt-f"],
    ["Rename symbol", "F2"], ["Quick fix", "Mod-."], ["Find and replace", "Mod-f"],
  ] },
  { title: "Preview", rows: [
    ["Follow a link", "Click"], ["Jump to the source", "Mod-Click"], ["Back after a link jump", "Alt-ArrowLeft"], ["Next / previous page", "PageDown"], ["Zoom", "="],
  ] },
  { title: "Workspace", rows: [
    ["Toggle sidebar", "Mod-\\"], ["Close tab", "Alt-w"], ["Next / previous tab", "Alt-Shift-]"], ["New file", "Alt-n"], ["Toggle problems", "Mod-j"], ["Export…", "Mod-Shift-e"], ["Editor font size", "Mod-="], ["Save (formats if enabled)", "Mod-s"], ["This cheat sheet", "?"],
  ] },
];

export function ShortcutsDialog() {
  const open = useWorkspace((s) => s.shortcutsOpen);
  const set = useWorkspace((s) => s.setShortcutsOpen);
  return (
    <Dialog open={open} onClose={() => set(false)} title="Keyboard shortcuts" width={760} description="Browsers reserve Cmd/Ctrl+W, T and N, so tab actions use Alt. Install the app (browser menu, Install) or use focus mode from the command palette to also capture those.">
      <div className="keys__customize"><button type="button" className="btn btn--sm" onClick={() => { set(false); useWorkspace.getState().setKeybindingsOpen(true); }}>Customize shortcuts…</button></div>
      <div className="keys">
        {SECTIONS.map((s) => (
          <section key={s.title} className="keys__sec">
            <h3 className="keys__title">{s.title}</h3>
            <dl className="keys__list">
              {s.rows.map(([label, k]) => (
                <div key={label} className="keys__row"><dt>{label}</dt><dd><kbd className="kbd">{formatShortcut(k)}</kbd></dd></div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Dialog>
  );
}
