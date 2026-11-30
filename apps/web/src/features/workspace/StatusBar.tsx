import { isTouchDevice } from "~/lib/viewport";
import { AlertCircle, AlertTriangle, WrapText, Keyboard } from "lucide-react";
import { useEditorStatus } from "~/features/editor/status";
import { useLsp, type LspStatus } from "~/features/editor/lsp/store";
import { useDiagnostics } from "~/features/problems/store";
import { useUi } from "~/lib/uiStore";
import { Tip } from "~/ui/Tooltip";
import { SaveIndicator } from "./SaveIndicator";
import { WordCounter } from "~/features/wordcount/WordCounter";
import { AiCheckButton } from "~/features/aicheck/AiCheck";
import { AuthorshipToggle } from "~/features/authorship/AuthorshipToggle";
import { SpellMenu } from "~/features/spell/SpellMenu";
import { useSession } from "~/features/collab/hooks";
import { useWorkspace } from "./store";
import { fileKind } from "~/features/notes/kind";

const LSP_LABEL: Record<LspStatus, string> = {
  idle: "Language server off", connecting: "Language server starting", ready: "Language server ready",
  reconnecting: "Language server reconnecting", unavailable: "Language server unavailable (basic editing only)",
};

export function StatusBar() {
  const { line, column, selected, vimMode } = useEditorStatus();
  const lsp = useLsp((s) => s.status);
  const capped = useLsp((s) => s.capped);
  const busy = useLsp((s) => s.busy);
  const retry = useLsp((s) => s.retry);
  const diagnostics = useDiagnostics();
  const errors = diagnostics.filter((d) => d.severity === "error").length;
  const warnings = diagnostics.length - errors;
  const { panelOpen, wrap, vim, set } = useUi();
  const session = useSession();
  const active = useWorkspace((s) => s.active);
  const typst = !active || fileKind(active) === "typst"; // the language server only serves Typst

  return (
    <footer className="statusbar">
      <div className="statusbar__group">
        <Tip label="Problems" shortcut="Mod-j" side="top" desc={diagnostics.length ? diagnostics.slice(0, 3).map((d) => `${d.file ?? "project"}:${d.line}  ${d.message.split(/[,\n]/)[0]!.slice(0, 60)}`).join("\n") : "No errors or warnings"}>
        <button type="button" className="sb-btn" onClick={() => set("panelOpen", !panelOpen)} aria-pressed={panelOpen} aria-label={`${errors} ${warnings}. Problems: ${errors} errors, ${warnings} warnings`}>
          <AlertCircle size={13} className={errors ? "sb-err" : ""} aria-hidden="true" /><span className="tnum" aria-hidden="true">{errors}</span>{" "}
          <AlertTriangle size={13} className={warnings ? "sb-warn" : ""} aria-hidden="true" /><span className="tnum" aria-hidden="true">{warnings}</span>
        </button>
        </Tip>
        <SpellMenu />
        {typst && <Tip label={busy ? "Too many editor language sessions on this server, try again shortly" : capped ? "Too many editor sessions: close a tab" : LSP_LABEL[lsp]} desc={busy ? "Editing continues in basic mode. It retries on its own, or press Retry." : capped ? "Your account has as many language-server sessions as the server allows. Editing continues in basic mode; it retries on its own." : undefined} side="top">
          <span className={`sb-lsp sb-lsp--${lsp}`} role="status" aria-label={busy ? "Too many editor language sessions on this server, try again shortly" : capped ? "Too many editor sessions: close a tab" : LSP_LABEL[lsp]}>
            <span className="sb-lsp__dot" />
            <span className="sb-lsp__text">{busy ? "server busy" : capped ? "too many tabs" : lsp === "ready" ? "tinymist" : lsp === "unavailable" || lsp === "idle" ? "basic mode" : "tinymist…"}</span>
          </span>
        </Tip>}
        {typst && busy && retry && <button type="button" className="sb-btn" onClick={retry}>Retry</button>}
      </div>
      <div className="statusbar__group">
        <SaveIndicator session={session} />
        {vimMode && <span className="sb-vim">{vimMode.toUpperCase()}</span>}
        <span className="sb-item tnum">Ln {line}, Col {column}{selected > 0 ? ` (${selected} selected)` : ""}</span>
        <WordCounter />
        <AiCheckButton />
        <AuthorshipToggle />
        <Tip label="Soft wrap" side="top"><button type="button" className={`sb-btn${wrap ? " is-on" : ""}`} aria-pressed={wrap} aria-label="Soft wrap" onClick={() => set("wrap", !wrap)}><WrapText size={13} /></button></Tip>
        {!isTouchDevice() && <Tip label="Vim keybindings" side="top"><button type="button" className={`sb-btn${vim ? " is-on" : ""}`} aria-pressed={vim} aria-label="Vim keybindings" onClick={() => set("vim", !vim)}><Keyboard size={13} /><span>Vim</span></button></Tip>}
      </div>
    </footer>
  );
}
