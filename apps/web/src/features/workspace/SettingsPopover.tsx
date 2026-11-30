import { useRef, useState } from "react";
import { Minus, Plus, Settings2 } from "lucide-react";
import { Popover } from "~/ui/Popover";
import { Tip } from "~/ui/Tooltip";
import { useUi } from "~/lib/uiStore";
import { useWorkspace } from "./store";

function Toggle({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange(v: boolean): void }) {
  return (
    <label className="setrow">
      <span className="setrow__text"><span className="setrow__label">{label}</span>{hint && <span className="setrow__hint">{hint}</span>}</span>
      <input type="checkbox" role="switch" className="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

/** Editor preferences. Persisted in this browser. */
export function SettingsPopover({ hideButton }: { hideButton?: boolean } = {}) {
  const ref = useRef<HTMLButtonElement>(null);
  const open = useWorkspace((s) => s.settingsOpen);
  const setOpen = (v: boolean | ((o: boolean) => boolean)) => useWorkspace.getState().setSettingsOpen(typeof v === "function" ? v(useWorkspace.getState().settingsOpen) : v);
  const ui = useUi();
  return (
    <>
      {!hideButton && <Tip label="Editor settings">
        <button ref={ref} type="button" className="icon-btn" aria-label="Editor settings" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)}><Settings2 size={16} /></button>
      </Tip>}
      <Popover open={open} onClose={() => setOpen(false)} anchor={ref} placement="bottom-end" label="Editor settings" className="setpop">
        <div className="setrow">
          <span className="setrow__text"><span className="setrow__label">Font size</span></span>
          <span className="stepper">
            <button type="button" className="icon-btn icon-btn--sm" aria-label="Smaller" onClick={() => ui.set("fontSize", Math.max(10, ui.fontSize - 1))}><Minus size={14} /></button>
            <span className="stepper__v tnum">{ui.fontSize}px</span>
            <button type="button" className="icon-btn icon-btn--sm" aria-label="Larger" onClick={() => ui.set("fontSize", Math.min(26, ui.fontSize + 1))}><Plus size={14} /></button>
          </span>
        </div>
        <Toggle label="Soft wrap" checked={ui.wrap} onChange={(v) => ui.set("wrap", v)} />
        <Toggle label="Vim keybindings" checked={ui.vim} onChange={(v) => ui.set("vim", v)} />
        <Toggle label="Format on save" hint="Cmd/Ctrl-S runs the formatter" checked={ui.formatOnSave} onChange={(v) => ui.set("formatOnSave", v)} />
        <div className="setpop__sep" />
        <Toggle label="Formatting toolbar" checked={ui.toolbar} onChange={(v) => ui.set("toolbar", v)} />
        <Toggle label="Rainbow brackets" checked={ui.rainbow} onChange={(v) => ui.set("rainbow", v)} />
        <Toggle label="Indent guides" checked={ui.guides} onChange={(v) => ui.set("guides", v)} />
        <Toggle label="Show whitespace" checked={ui.whitespace} onChange={(v) => ui.set("whitespace", v)} />
      </Popover>
    </>
  );
}
