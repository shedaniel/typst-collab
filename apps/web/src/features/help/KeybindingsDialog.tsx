import { useEffect, useState } from "react";
import { RotateCcw } from "lucide-react";
import { Dialog } from "~/ui/Dialog";
import { ACTIONS, conflictsFor, eventToSpec, isReserved, keyOf, useKeymap, type ActionDef } from "~/lib/keymap";
import { formatShortcut } from "~/lib/platform";
import { useWorkspace } from "~/features/workspace/store";
import "./help.css";

const GROUPS: ActionDef["group"][] = ["Navigate", "Write", "Edit", "Workspace", "Tabs"];

type Pending = { id: string; spec: string; problem: { kind: "reserved" } | { kind: "conflict"; with: ActionDef } | null };

/** Rebind actions: press the new combination; conflicts must be resolved and browser-reserved combos are refused. */
export function KeybindingsDialog() {
  const open = useWorkspace((s) => s.keybindingsOpen);
  const setOpen = useWorkspace((s) => s.setKeybindingsOpen);
  const { overrides, set, reset, resetAll } = useKeymap();
  const [capturing, setCapturing] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);

  useEffect(() => {
    if (!capturing) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") { setCapturing(null); setPending(null); return; }
      const spec = eventToSpec(e);
      if (!spec) return;
      const conflict = conflictsFor(spec, capturing)[0];
      const problem: Pending["problem"] = isReserved(spec) ? { kind: "reserved" } : conflict ? { kind: "conflict", with: conflict } : null;
      if (!problem) { set(capturing, spec); setCapturing(null); setPending(null); } else setPending({ id: capturing, spec, problem });
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [capturing, set]);

  const close = () => { setOpen(false); setCapturing(null); setPending(null); };
  const swap = () => {
    if (!pending || pending.problem?.kind !== "conflict") return;
    const other = pending.problem.with;
    set(other.id, keyOf(pending.id));
    set(pending.id, pending.spec);
    setCapturing(null); setPending(null);
  };

  return (
    <Dialog open={open} onClose={close} title="Customize shortcuts" width={640}
      description="Click Change, then press the new combination. Esc cancels. Changes apply immediately and stay in this browser."
      footer={<><button type="button" className="btn" onClick={resetAll} disabled={!Object.keys(overrides).length}><RotateCcw size={14} /> Reset all</button><button type="button" className="btn btn--primary" onClick={close}>Done</button></>}>
      <div className="kb">
        {GROUPS.map((g) => (
          <section key={g} className="kb__group">
            <h3 className="keys__title">{g}</h3>
            {ACTIONS.filter((a) => a.group === g).map((a) => {
              const cur = keyOf(a.id);
              const changed = a.id in overrides;
              const isCap = capturing === a.id;
              return (
                <div key={a.id} className={`kb__row${isCap ? " is-capturing" : ""}`}>
                  <span className="kb__label">{a.label}</span>
                  {isCap ? <span className="kb__prompt" role="status">{pending ? formatShortcut(pending.spec) : "Press keys…"}</span> : <kbd className={`kbd${changed ? " kb__changed" : ""}`}>{formatShortcut(cur)}</kbd>}
                  <button type="button" className="btn btn--sm" onClick={() => { setPending(null); setCapturing(isCap ? null : a.id); }}>{isCap ? "Cancel" : "Change"}</button>
                  <button type="button" className="icon-btn icon-btn--sm" aria-label={`Reset ${a.label}`} disabled={!changed} onClick={() => reset(a.id)}><RotateCcw size={13} /></button>
                  {isCap && pending?.problem && (
                    <div className="kb__warn" role="alert">
                      {pending.problem.kind === "reserved"
                        ? <>The browser keeps {formatShortcut(pending.spec)} for itself, so a page can’t use it. Try an Alt combination, or install the app or use focus mode.</>
                        : <>{formatShortcut(pending.spec)} is already “{pending.problem.with.label}”. <button type="button" className="link-btn" onClick={swap}>Swap them</button></>}
                    </div>
                  )}
                </div>
              );
            })}
          </section>
        ))}
      </div>
    </Dialog>
  );
}
