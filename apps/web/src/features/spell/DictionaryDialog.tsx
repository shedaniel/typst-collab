import { useState } from "react";
import { X } from "lucide-react";
import { Dialog } from "~/ui/Dialog";
import { useSession } from "~/features/collab/hooks";
import { addToPersonal, addToProject, removeFromProject } from "./dictionary";
import { useSpellPrefs, useSpellRuntime } from "./store";

export function DictionaryDialog({ open, onClose }: { open: boolean; onClose(): void }) {
  const session = useSession();
  const project = useSpellRuntime((s) => s.projectWords);
  const personal = useSpellPrefs((s) => s.personal);
  const remove = useSpellPrefs((s) => s.removePersonal);
  const [word, setWord] = useState("");
  const [scope, setScope] = useState<"project" | "personal">("project");

  const add = (e: React.FormEvent) => {
    e.preventDefault();
    const w = word.trim();
    if (!w) return;
    if (scope === "project") addToProject(session, w); else addToPersonal(w);
    setWord("");
  };

  return (
    <Dialog open={open} onClose={onClose} title="Dictionary" width={560} description="Words listed here are never flagged. The project dictionary is shared with everyone; your own stays in this browser.">
      <form className="dict-add" onSubmit={add}>
        <input className="input" value={word} onChange={(e) => setWord(e.target.value)} placeholder="Add a word, e.g. Typst" aria-label="Word to add" spellCheck={false} autoFocus />
        <div className="segmented" role="group" aria-label="Where to add">
          <button type="button" aria-pressed={scope === "project"} onClick={() => setScope("project")}>Project</button>
          <button type="button" aria-pressed={scope === "personal"} onClick={() => setScope("personal")}>Mine</button>
        </div>
        <button type="submit" className="btn btn--primary" disabled={!word.trim()}>Add</button>
      </form>
      <div className="dict-cols">
        <WordList title="Project dictionary" hint="Shared with collaborators" words={project} onRemove={(w) => removeFromProject(session, w)} />
        <WordList title="My dictionary" hint="This browser only" words={personal} onRemove={remove} />
      </div>
    </Dialog>
  );
}

function WordList({ title, hint, words, onRemove }: { title: string; hint: string; words: string[]; onRemove(w: string): void }) {
  return (
    <section className="dict-list">
      <h3 className="dict-list__title">{title} <span className="badge">{words.length}</span></h3>
      <p className="dict-list__hint">{hint}</p>
      <ul className="dict-list__words">
        {words.length === 0 && <li className="dict-list__empty">No words yet.</li>}
        {[...words].sort((a, b) => a.localeCompare(b)).map((w) => (
          <li key={w} className="dict-word"><span title={w}>{w}</span><button type="button" className="icon-btn icon-btn--sm" aria-label={`Remove ${w}`} onClick={() => onRemove(w)}><X size={13} /></button></li>
        ))}
      </ul>
    </section>
  );
}
