import { useMemo, useState } from "react";
import { Plus, X } from "lucide-react";
import { Dialog } from "~/ui/Dialog";
import { Tip } from "~/ui/Tooltip";
import { toast } from "~/lib/toasts";
import { useSession } from "~/features/collab/hooks";
import type { CollabSession } from "~/features/collab/session";
import { useWorkspace } from "~/features/workspace/store";
import { VALID_KEY, appendEntryEdit, applyEdits, detectStyle, parseBibtex, serializeEntry, updateEntryEdits, type BibEntry, type BibField } from "./bibtex";
import { createTextFile, editFile, editFiles, textOf } from "./actions";
import { revealItem, useBibUi } from "./bibUi";
import { ENTRY_TYPES, LONG_FIELDS, TYPE_FIELDS, typeLabel } from "./format";
import { isLabelLiteral, renameCitationEdits } from "./usage";
import { useBibSnapshot } from "./BibliographyPanel";

interface Row { name: string; value: string; orig: BibField | null }

/** Edit an existing BibTeX entry, or create a new one. Mounted by the panel; driven by `useBibUi().dialog`. */
export function EntryDialog() {
  const dialog = useBibUi((s) => s.dialog);
  const close = () => useBibUi.getState().set({ dialog: null });
  const active = dialog?.kind === "edit" || dialog?.kind === "new";
  return (
    <Dialog open={active} onClose={close} width={640} title={dialog?.kind === "edit" ? `Edit ${dialog.key}` : "New reference"}
      description={dialog?.kind === "edit" ? `In ${dialog.path}. Only the fields you change are rewritten; the rest of the file keeps its formatting.` : "Values are BibTeX: wrap words in {braces} to keep their capitalisation."}>
      {active && <EntryForm key={dialog.kind === "edit" ? `${dialog.path}#${dialog.key}` : "new"} edit={dialog.kind === "edit" ? dialog : null} onDone={close} />}
    </Dialog>
  );
}

function fieldsFor(type: string, entry: BibEntry | null): Row[] {
  const preset = TYPE_FIELDS[type.toLowerCase()] ?? TYPE_FIELDS.misc!;
  const rows: Row[] = preset.map((p) => { const name = p.replace("*", ""); const f = entry?.fields.find((x) => x.key === name) ?? null; return { name: f?.name ?? name, value: f?.raw ?? "", orig: f }; });
  for (const f of entry?.fields ?? []) if (!rows.some((r) => r.name.toLowerCase() === f.key)) rows.push({ name: f.name, value: f.raw, orig: f });
  return rows;
}

function EntryForm({ edit, onDone }: { edit: { key: string; path: string } | null; onDone(): void }) {
  const session = useSession();
  const snap = useBibSnapshot(session);
  const projectId = useWorkspace((s) => s.projectId);
  // the file as it was when the dialog opened: edits are computed against it, and saving checks nobody changed it since
  const [base] = useState(() => (edit ? textOf(session, edit.path) : null));
  const original = useMemo(() => (edit && base != null ? parseBibtex(base).entries.find((e) => e.key === edit.key) ?? null : null), [edit, base]);
  const [type, setType] = useState(original?.type ?? "article");
  const [key, setKey] = useState(original?.key ?? "");
  const [rows, setRows] = useState<Row[]>(() => fieldsFor(original?.type ?? "article", original));
  const [newField, setNewField] = useState("");
  const [updateUses, setUpdateUses] = useState(true);
  const [busy, setBusy] = useState(false);
  const defaultTarget = snap.bibliographyPaths.find((p) => snap.bibFiles.includes(p)) ?? snap.bibFiles[0] ?? "";
  const [target, setTarget] = useState(edit?.path ?? defaultTarget);

  const required = new Set((TYPE_FIELDS[type.toLowerCase()] ?? []).filter((f) => f.endsWith("*")).map((f) => f.slice(0, -1)));
  const changeType = (t: string) => {
    setType(t);
    // keep what was typed, add the new type's common fields
    setRows((cur) => {
      const next = fieldsFor(t, null).map((r) => cur.find((c) => c.name.toLowerCase() === r.name.toLowerCase()) ?? r);
      for (const c of cur) if (c.value && !next.some((n) => n.name.toLowerCase() === c.name.toLowerCase())) next.push(c);
      return next;
    });
  };

  const taken = new Set(snap.items.filter((it) => !(edit && it.key === edit.key && it.path === edit.path)).map((it) => it.key));
  const keyError = !key ? "A key is needed to cite the entry" : !VALID_KEY.test(key) ? "No spaces, commas, braces or quotes" : taken.has(key) ? "Another entry already uses this key" : null;
  const renaming = !!original && key !== original.key && !keyError;
  const uses = original ? snap.usesByKey.get(original.key) ?? [] : [];
  const useFiles = new Set(uses.map((u) => u.path)).size;

  const draftFields = rows.filter((r) => r.value.trim()).map((r) => ({ name: r.name, value: r.value.trim() }));
  const src = edit ? base ?? "" : target ? textOf(session, target) ?? "" : "";
  const edits = original ? updateEntryEdits(src, original, {
    type, key,
    fields: Object.fromEntries([
      ...rows.map((r) => [r.name, r.value.trim() || null] as const),
      ...original.fields.filter((f) => !rows.some((r) => r.orig === f)).map((f) => [f.name, null] as const),
    ]),
  }) : [];
  const preview = useMemo(() => {
    if (!original) return serializeEntry({ type, key: key || "key", fields: draftFields }, src ? detectStyle(src, parseBibtex(src).entries) : {});
    const next = applyEdits(src, edits);
    const delta = edits.reduce((d, e) => (e.from < original.range.to ? d + e.insert.length - (e.to - e.from) : d), 0);
    return next.slice(original.range.from, original.range.to + delta);
  }, [src, edits, original, type, key, draftFields]); // eslint-disable-line react-hooks/exhaustive-deps

  const missing = [...required].filter((r) => !rows.some((x) => x.name.toLowerCase() === r && x.value.trim()));
  const dirty = original ? edits.length > 0 : draftFields.length > 0;

  const save = async () => {
    if (keyError || busy) return;
    setBusy(true);
    try {
      if (original && edit) {
        const fresh = textOf(session, edit.path);
        if (fresh !== src) { toast.error("The file changed while you were editing", "Reopen the entry to see the latest version."); return; }
        if (renaming && updateUses && uses.length) {
          const byPath = renameCitationEdits(uses, original.key, key);
          byPath.set(edit.path, [...(byPath.get(edit.path) ?? []), ...edits]);
          editFiles(session, byPath);
          toast.success(`Renamed to ${key}`, `${uses.length} citation${uses.length > 1 ? "s" : ""} updated in ${useFiles} file${useFiles > 1 ? "s" : ""}.${isLabelLiteral(key) ? "" : " The new key needs #cite(label(…)) syntax."}`);
        } else {
          editFile(session, edit.path, edits);
          toast.success(`Saved ${key}`);
        }
        revealItem({ path: edit.path, key });
      } else {
        const text = serializeEntry({ type, key, fields: draftFields }, src ? detectStyle(src, parseBibtex(src).entries) : {});
        await addEntryText(session, projectId, target || "refs.bib", text);
        revealItem({ path: target || "refs.bib", key });
      }
      onDone();
    } catch (e) {
      toast.error("Could not save the entry", e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  };

  const addField = () => {
    const name = newField.trim().toLowerCase();
    if (!/^[a-z][\w-]*$/.test(name)) return;
    if (!rows.some((r) => r.name.toLowerCase() === name)) setRows((r) => [...r, { name, value: "", orig: null }]);
    setNewField("");
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-field="${name}"]`)?.focus());
  };

  if (edit && !original) return <p className="dialog__text">This entry no longer exists in {edit.path}.</p>;

  return (
    <form className="bibf" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <div className="bibf__top">
        <label className="field"><span className="field__label">Type</span>
          <select className="input" value={type.toLowerCase()} onChange={(e) => changeType(e.target.value)}>
            {!ENTRY_TYPES.includes(type.toLowerCase()) && <option value={type.toLowerCase()}>{typeLabel(type)} (@{type})</option>}
            {ENTRY_TYPES.map((t) => <option key={t} value={t}>{typeLabel(t)} (@{t})</option>)}
          </select>
        </label>
        <label className="field"><span className="field__label">Cite key</span>
          <input className="input bibf__mono" value={key} onChange={(e) => setKey(e.target.value.replace(/\s/g, ""))} spellCheck={false} aria-invalid={!!key && !!keyError} placeholder="author2024word" autoFocus={!edit} />
          {key && keyError && <span className="field__error">{keyError}</span>}
        </label>
        {!edit && (
          <label className="field"><span className="field__label">File</span>
            <select className="input" value={target} onChange={(e) => setTarget(e.target.value)}>
              {snap.bibFiles.map((p) => <option key={p} value={p}>{p}</option>)}
              {!snap.bibFiles.length && <option value="">refs.bib (new file)</option>}
            </select>
          </label>
        )}
      </div>
      {renaming && uses.length > 0 && (
        <label className="bibf__rename">
          <input type="checkbox" checked={updateUses} onChange={(e) => setUpdateUses(e.target.checked)} />
          <span>Also update the {uses.length} citation{uses.length > 1 ? "s" : ""} of <code>{original!.key}</code> in {useFiles} file{useFiles > 1 ? "s" : ""}{isLabelLiteral(key) ? "" : " (switches them to #cite(label(…)) because of the key’s characters)"}</span>
        </label>
      )}
      <div className="bibf__fields">
        {rows.map((r, i) => {
          const lower = r.name.toLowerCase();
          const isPreset = (TYPE_FIELDS[type.toLowerCase()] ?? []).some((p) => p.replace("*", "") === lower);
          const macro = r.orig?.delim === "bare" && !/^\d+$/.test(r.orig.raw);
          const set = (v: string) => setRows((x) => x.map((y, k) => (k === i ? { ...y, value: v } : y)));
          return (
            <div key={r.name} className={`bibf__field${LONG_FIELDS.has(lower) ? " is-wide" : ""}`}>
              <label className="field__label" htmlFor={`bibf-${lower}`}>{r.name}{required.has(lower) && <span className="bibf__req" aria-label="required">*</span>}{macro && <span className="bibf__hint"> · uses @string</span>}</label>
              <div className="bibf__inputrow">
                {LONG_FIELDS.has(lower) && lower !== "author" && lower !== "editor"
                  ? <textarea id={`bibf-${lower}`} data-field={lower} className="input bibf__area" rows={lower === "abstract" ? 4 : 2} value={r.value} onChange={(e) => set(e.target.value)} />
                  : <input id={`bibf-${lower}`} data-field={lower} className={`input${/^(doi|url|isbn|issn|eprint|pages|year|date|urldate)$/.test(lower) ? " bibf__mono" : ""}`} value={r.value} onChange={(e) => set(e.target.value)} spellCheck={!/^(doi|url|isbn|issn|eprint)$/.test(lower)}
                    placeholder={lower === "author" ? "Last, First and Last, First" : lower === "pages" ? "12--34" : lower === "doi" ? "10.1000/xyz" : undefined} />}
                {!isPreset && (
                  <Tip label={`Remove ${r.name}`}>
                    <button type="button" className="icon-btn icon-btn--sm" aria-label={`Remove field ${r.name}`} onClick={() => setRows((x) => x.filter((_, k) => k !== i))}><X size={13} /></button>
                  </Tip>
                )}
              </div>
            </div>
          );
        })}
      </div>
      <div className="bibf__add">
        <input className="input bibf__mono" value={newField} onChange={(e) => setNewField(e.target.value.replace(/\s/g, ""))} placeholder="Add a field: abstract, isbn, edition…" aria-label="New field name" list="bibf-fieldnames"
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addField(); } }} spellCheck={false} />
        <datalist id="bibf-fieldnames">{["abstract", "address", "annote", "chapter", "edition", "editor", "eprint", "archiveprefix", "primaryclass", "howpublished", "isbn", "issn", "keywords", "language", "month", "note", "number", "organization", "publisher", "series", "urldate", "volume", "date", "journaltitle", "location"].map((f) => <option key={f} value={f} />)}</datalist>
        <button type="button" className="btn btn--sm" onClick={addField} disabled={!/^[a-z][\w-]*$/i.test(newField)}><Plus size={13} /> Add field</button>
      </div>
      <div className="bibf__preview"><span className="bibf__preview-label">BibTeX</span><pre className="bibf__code"><code>{preview}</code></pre></div>
      <div className="bibf__foot">
        {missing.length > 0 && <span className="bibf__missing">Usually needed: {missing.join(", ")}</span>}
        <button type="button" className="btn" onClick={onDone}>Cancel</button>
        <button type="submit" className={`btn btn--primary${busy ? " is-busy" : ""}`} disabled={!!keyError || !dirty}>{edit ? "Save" : "Add reference"}</button>
      </div>
    </form>
  );
}

/** Append entry text to a .bib file, creating it (and offering `#bibliography`) when needed. */
export async function addEntryText(session: CollabSession, projectId: string | null, path: string, text: string) {
  const src = textOf(session, path);
  if (src == null) {
    if (!projectId) throw new Error("The project is not connected");
    await createTextFile(session, projectId, path, `${text}\n`);
  } else editFile(session, path, [appendEntryEdit(src, text)]);
}
