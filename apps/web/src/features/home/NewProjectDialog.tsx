import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { TemplateSummary } from "@typst-collab/shared";
import { Dialog } from "~/ui/Dialog";
import { api, errorMessage } from "~/lib/api";
import { useAsync } from "~/lib/useAsync";
import { TemplateSheet } from "./TemplateSheet";

export function NewProjectDialog({ open, onClose }: { open: boolean; onClose(): void }) {
  const navigate = useNavigate();
  const templates = useAsync(() => (open ? api.templates() : Promise.resolve([] as TemplateSummary[])), [open]);
  const [selected, setSelected] = useState("blank");
  const [name, setName] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const list = templates.data ?? [];
  const current = list.find((t) => t.id === selected) ?? list[0];

  useEffect(() => {
    if (!open) return;
    setName(""); setTouched(false); setError(undefined); setSelected("blank");
  }, [open]);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    const finalName = name.trim() || (current && current.id !== "blank" ? `Untitled ${current.name.toLowerCase()}` : "Untitled project");
    setBusy(true); setError(undefined);
    try {
      const p = await api.createProject(finalName, current?.id);
      navigate(`/p/${p.id}`);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  const categories = [...new Set(list.map((t) => t.category))];

  return (
    <Dialog
      open={open} onClose={onClose} title="New project" width={760}
      description="Pick a starting point. You can change everything later."
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" form="new-project" className={`btn btn--primary${busy ? " is-busy" : ""}`} disabled={busy || templates.loading}>Create project</button>
        </>
      }
    >
      <form id="new-project" className="newp" onSubmit={create}>
        <div className="newp__list" role="radiogroup" aria-label="Templates">
          {templates.loading && !templates.data && [0, 1, 2, 3].map((i) => <div key={i} className="skeleton newp__skel" />)}
          {templates.error && <p className="field__error">Templates failed to load: {templates.error.message}</p>}
          {categories.map((cat) => (
            <div key={cat} className="newp__group">
              <div className="newp__cat">{cat}</div>
              {list.filter((t) => t.category === cat).map((t) => (
                <button key={t.id} type="button" role="radio" aria-checked={current?.id === t.id} className="newp__item" onClick={() => setSelected(t.id)}>
                  <span className="newp__item-name">{t.name}</span>
                </button>
              ))}
            </div>
          ))}
        </div>
        <div className="newp__detail">
          {current && (
            <>
              <TemplateSheet template={current} />
              <div className="newp__about">
                <h3 className="newp__tpl-name">{current.name}</h3>
                <p className="newp__tpl-desc">{current.description}</p>
              </div>
            </>
          )}
          <label className="field">
            <span className="field__label">Project name</span>
            <input
              className="input" value={name} placeholder={current && current.id !== "blank" ? `Untitled ${current.name.toLowerCase()}` : "Untitled project"} maxLength={80} autoFocus
              aria-invalid={touched && !!error} onChange={(e) => { setName(e.target.value); setTouched(true); }}
            />
            {error && <span className="field__error" role="alert">{error}</span>}
          </label>
        </div>
      </form>
    </Dialog>
  );
}
