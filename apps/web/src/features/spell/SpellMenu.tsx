import { useRef, useState } from "react";
import { BookA, Languages, SpellCheck2 } from "lucide-react";
import { Menu, type MenuItem } from "~/ui/Menu";
import { editorBridge } from "~/features/editor/bridge";
import { useSession } from "~/features/collab/hooks";
import { useWorkspace } from "~/features/workspace/store";
import { SPELL_LANGS, spellLangByCode } from "./languages";
import { useSpellPrefs, useSpellRuntime } from "./store";
import { jumpMisspelling } from "./extension";
import { setProjectLanguage } from "./dictionary";
import { DictionaryDialog } from "./DictionaryDialog";
import "./spell.css";

/** Status-bar entry: spelling on/off, language, writing checks, dictionary. */
export function SpellMenu() {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [dictOpen, setDictOpen] = useState(false);
  const session = useSession();
  const p = useSpellPrefs();
  const { items, status, langs } = useSpellRuntime();
  const active = useWorkspace((s) => s.active);
  const count = items.filter((i) => i.kind === "spelling").length;
  const label = !p.enabled ? "Spelling off" : status === "unavailable" ? "Spelling unavailable" : count ? `${count} spelling` : "Spelling";
  const auto = p.lang === "auto";
  const shown = auto ? (langs[0] ?? "auto") : p.lang;

  const menu: MenuItem[] = [
    { id: "on", label: "Check spelling", checked: p.enabled, onSelect: () => p.set("enabled", !p.enabled) },
    { id: "next", label: "Next misspelling", shortcut: "F7", disabled: !count || !active, onSelect: () => { const v = editorBridge.view; if (v) jumpMisspelling(v, 1); } },
    { separator: true },
    { heading: "Language" },
    { id: "auto", label: "Automatic", hint: "Follows #set text(lang: …), then the project and browser language", checked: auto, onSelect: () => p.set("lang", "auto") },
    ...SPELL_LANGS.map((l) => ({ id: `l-${l.code}`, label: l.label, checked: p.lang === l.code, onSelect: () => p.set("lang", l.code) })),
    { id: "proj", needs: "edit", label: "Use this language for the whole project", disabled: auto, onSelect: () => setProjectLanguage(session, p.lang) },
    { separator: true },
    { id: "comments", label: "Check comments", checked: p.checkComments, onSelect: () => p.set("checkComments", !p.checkComments) },
    { id: "writing", label: "Writing checks", hint: "Repeated words and double spaces", checked: p.writingChecks, onSelect: () => p.set("writingChecks", !p.writingChecks) },
    { id: "caps", label: "Ignore ALL CAPS words", checked: p.ignoreCaps, onSelect: () => p.set("ignoreCaps", !p.ignoreCaps) },
    { id: "camel", label: "Ignore camelCase words", checked: p.ignoreCamel, onSelect: () => p.set("ignoreCamel", !p.ignoreCamel) },
    { separator: true },
    { id: "dict", label: "Manage dictionary…", icon: <BookA size={14} />, onSelect: () => setDictOpen(true) },
  ];

  return (
    <>
      <button ref={ref} type="button" className={`sb-btn${p.enabled ? "" : " sb-off"}`} aria-haspopup="menu" aria-expanded={open} aria-label={`${label}${p.enabled && shown !== "auto" ? ` ${spellLangByCode(shown)?.code.toUpperCase() ?? shown.toUpperCase()}` : ""}. Spelling settings`} onClick={() => setOpen((o) => !o)}>
        <SpellCheck2 size={13} /><span className="tnum">{label}</span>{" "}
        {p.enabled && shown !== "auto" && <span className="sb-lang"><Languages size={11} />{spellLangByCode(shown)?.code.toUpperCase() ?? shown.toUpperCase()}</span>}
      </button>
      <Menu open={open} onClose={() => setOpen(false)} anchor={ref} placement="top-start" label="Spelling" items={menu} />
      <DictionaryDialog open={dictOpen} onClose={() => setDictOpen(false)} />
    </>
  );
}
