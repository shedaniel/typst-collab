import { checkAuthResponse } from "~/lib/api";
import { useMemo, useRef, useState } from "react";
import { Search, TriangleAlert } from "lucide-react";
import type { CiteLookupResult } from "@typst-collab/shared";
import { Dialog } from "~/ui/Dialog";
import { toast, useToasts } from "~/lib/toasts";
import { useSession } from "~/features/collab/hooks";
import { useWorkspace } from "~/features/workspace/store";
import { VALID_KEY, parseBibtex, updateEntryEdits, applyEdits } from "./bibtex";
import { addBibliographyCall, insertCitation, textOf } from "./actions";
import { revealItem, useBibUi } from "./bibUi";
import { addEntryText } from "./EntryDialog";
import { useBibSnapshot } from "./BibliographyPanel";
import { typeLabel } from "./format";

export function AddDialog() {
  const dialog = useBibUi((s) => s.dialog);
  const set = useBibUi((s) => s.set);
  const open = dialog?.kind === "add";
  const tab = open ? dialog.tab : "lookup";
  return (
    <Dialog open={open} onClose={() => set({ dialog: null })} width={600} title="Add references"
      description="Entries are appended to a .bib file in the project, so collaborators see them right away.">
      {open && (
        <div className="bibadd">
          <div className="segmented" role="tablist" aria-label="How to add">
            <button type="button" role="tab" aria-selected={tab === "lookup"} onClick={() => set({ dialog: { kind: "add", tab: "lookup" } })}><Search size={13} /> Look up identifier</button>
            <button type="button" role="tab" aria-selected={tab === "paste"} onClick={() => set({ dialog: { kind: "add", tab: "paste" } })}>Paste BibTeX</button>
          </div>
          {tab === "lookup" ? <Lookup initial={dialog.query ?? ""} /> : <Paste />}
        </div>
      )}
    </Dialog>
  );
}

/** Which kind of identifier the user typed, for the hint under the field. */
export function identify(q: string): "doi" | "arxiv" | "isbn" | "url" | null {
  const s = q.trim();
  if (!s) return null;
  if (/(^|doi\.org\/|doi:\s*)10\.\d{4,9}\/\S+/i.test(s)) return "doi";
  if (/arxiv\.org\/(abs|pdf)\/|^(arxiv:)?\s*\d{4}\.\d{4,5}(v\d+)?$|^(arxiv:)?[a-z-]+(\.[A-Z]{2})?\/\d{7}(v\d+)?$/i.test(s)) return "arxiv";
  if (/^(isbn[:\s]*)?[\d\s-]{9,17}[\dXx]$/i.test(s) && [10, 13].includes(s.replace(/[^\dXx]/g, "").length)) return "isbn";
  if (/^https?:\/\//i.test(s)) return "url";
  return null;
}

const KIND_LABEL = { doi: "DOI", arxiv: "arXiv ID", isbn: "ISBN", url: "Web address" } as const;
const SOURCE_LABEL = { crossref: "Crossref", arxiv: "arXiv", openlibrary: "Open Library" } as const;

function useTargets() {
  const session = useSession();
  const snap = useBibSnapshot(session);
  const preferred = snap.bibliographyPaths.find((p) => snap.bibFiles.includes(p)) ?? snap.bibFiles[0] ?? "refs.bib";
  const [target, setTarget] = useState(preferred);
  const select = (
    <label className="field bibadd__target"><span className="field__label">Add to</span>
      <select className="input" value={target} onChange={(e) => setTarget(e.target.value)}>
        {snap.bibFiles.map((p) => <option key={p} value={p}>{p}</option>)}
        {!snap.bibFiles.length && <option value="refs.bib">refs.bib (new file)</option>}
      </select>
    </label>
  );
  return { session, snap, target, select };
}

function Lookup({ initial }: { initial: string }) {
  const { session, snap, target, select } = useTargets();
  const projectId = useWorkspace((s) => s.projectId);
  const [q, setQ] = useState(initial);
  const [state, setState] = useState<{ phase: "idle" } | { phase: "loading" } | { phase: "error"; title: string; detail: string } | { phase: "done"; result: CiteLookupResult }>({ phase: "idle" });
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const ctl = useRef<AbortController | null>(null);
  const kind = identify(q);
  const keys = useMemo(() => new Set(snap.items.map((i) => i.key)), [snap]);

  const lookup = async () => {
    const query = q.trim();
    if (!query) return;
    if (kind === "url") {
      setState({ phase: "error", title: "Only DOI and arXiv links can be looked up", detail: "For any other web page, create an @online entry with its address instead." });
      return;
    }
    ctl.current?.abort();
    const c = new AbortController();
    ctl.current = c;
    setState({ phase: "loading" });
    try {
      const params = new URLSearchParams({ q: query });
      if (projectId) params.set("project", projectId);
      if (keys.size) params.set("keys", [...keys].slice(0, 400).join(","));
      const res = await fetch(`/api/cite/lookup?${params}`, { signal: c.signal });
      if (!res.ok) {
        await checkAuthResponse(res);
        let message = "";
        try { message = ((await res.json()) as { error?: { message?: string } }).error?.message ?? ""; } catch { /* not JSON */ }
        const err = res.status === 400 ? { title: "That doesn’t look like a DOI, arXiv ID or ISBN", detail: message || "Try e.g. 10.1145/3292500, 1706.03762 or 978-0-262-03384-8." }
          : res.status === 404 ? { title: "Nothing found for that identifier", detail: message || "Check it for typos, or paste the BibTeX from the publisher’s page." }
          : res.status === 504 ? { title: "The lookup timed out", detail: "The citation service took too long. Try again, or paste BibTeX instead." }
          : res.status === 502 ? { title: "The citation service can’t be reached", detail: "The server may have no internet access. You can paste BibTeX instead." }
          : { title: "Lookup failed", detail: message || `The server answered ${res.status}.` };
        setState({ phase: "error", ...err });
        return;
      }
      const result = (await res.json()) as CiteLookupResult;
      setKey(result.key);
      setState({ phase: "done", result });
    } catch (e) {
      if ((e as Error).name === "AbortError") return;
      setState({ phase: "error", title: "Can’t reach the server", detail: "Check your connection and try again." });
    }
  };

  const result = state.phase === "done" ? state.result : null;
  const keyError = !result ? null : !key ? "A key is needed" : !VALID_KEY.test(key) ? "No spaces, commas, braces or quotes" : keys.has(key) ? "Already used in this project" : null;
  const bibtex = useMemo(() => {
    if (!result) return "";
    const p = parseBibtex(result.bibtex);
    const e = p.entries[0];
    return e && key && key !== e.key ? applyEdits(result.bibtex, updateEntryEdits(result.bibtex, e, { key })).trim() : result.bibtex.trim();
  }, [result, key]);

  const add = async () => {
    if (!result || keyError || busy) return;
    setBusy(true);
    try {
      await addEntryText(session, projectId, target, bibtex);
      useBibUi.getState().set({ dialog: null });
      revealItem({ path: target, key });
      notifyAdded([key], target, snap.hasBibliography, session);
    } catch (e) {
      toast.error("Could not add the reference", e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  };

  return (
    <form className="bibadd__body" onSubmit={(e) => { e.preventDefault(); if (result && !keyError) void add(); else void lookup(); }}>
      <label className="field">
        <span className="field__label">DOI, arXiv ID or ISBN</span>
        <div className="bibadd__row">
          <input className="input bibf__mono" value={q} onChange={(e) => { setQ(e.target.value); if (state.phase !== "loading") setState({ phase: "idle" }); }} placeholder="10.48550/arXiv.1706.03762" autoFocus spellCheck={false}
            onPaste={(e) => { const t = e.clipboardData.getData("text"); if (identify(t) && identify(t) !== "url") requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(".bibadd__go")?.click()); }} />
          <button type="button" className={`btn bibadd__go${state.phase === "loading" ? " is-busy" : ""}`} onClick={() => void lookup()} disabled={!q.trim()}>Look up</button>
        </div>
        <span className="field__hint">{kind ? `Looks like ${kind === "url" ? "a web address" : `${kind === "doi" ? "a" : "an"} ${KIND_LABEL[kind]}`}.` : "doi.org and arxiv.org links work too. Lookups go through this server to Crossref, arXiv and Open Library."}</span>
      </label>

      {state.phase === "error" && (
        <div className="bibadd__error" role="alert">
          <TriangleAlert size={15} aria-hidden="true" />
          <div><strong>{state.title}</strong><p>{state.detail}</p>
            <div className="bibadd__erractions">
              <button type="button" className="btn btn--sm" onClick={() => useBibUi.getState().set({ dialog: { kind: "add", tab: "paste" } })}>Paste BibTeX</button>
              <button type="button" className="btn btn--sm btn--ghost" onClick={() => useBibUi.getState().set({ dialog: { kind: "new" } })}>Type it in</button>
            </div>
          </div>
        </div>
      )}
      {state.phase === "loading" && <div className="bibadd__card is-loading" aria-busy="true"><div className="skeleton" style={{ height: 18, width: "80%" }} /><div className="skeleton" style={{ height: 12, width: "55%" }} /><div className="skeleton" style={{ height: 12, width: "35%" }} /></div>}
      {result && (
        <>
          <div className="bibadd__card">
            <div className="bibadd__title">{result.title || "(untitled)"}</div>
            <div className="bibadd__meta">{result.authors.slice(0, 6).join(", ")}{result.authors.length > 6 ? " et al." : ""}{result.year ? ` · ${result.year}` : ""}</div>
            <div className="bibadd__meta"><span className="badge">{typeLabel(parseBibtex(result.bibtex).entries[0]?.type ?? "misc")}</span> <span className="bibadd__src">via {SOURCE_LABEL[result.source]}</span></div>
          </div>
          <div className="bibadd__cols">
            <label className="field"><span className="field__label">Cite key</span>
              <input className="input bibf__mono" value={key} onChange={(e) => setKey(e.target.value.replace(/\s/g, ""))} aria-invalid={!!keyError} spellCheck={false} />
              {keyError && <span className="field__error">{keyError}</span>}
            </label>
            {select}
          </div>
          <div className="bibf__preview"><span className="bibf__preview-label">BibTeX</span><pre className="bibf__code"><code>{bibtex}</code></pre></div>
        </>
      )}
      <div className="bibf__foot">
        <button type="button" className="btn" onClick={() => useBibUi.getState().set({ dialog: null })}>Cancel</button>
        <button type="button" className={`btn btn--primary${busy ? " is-busy" : ""}`} disabled={!result || !!keyError} onClick={() => void add()}>Add {key ? <code className="bibadd__k">{key}</code> : "reference"}</button>
      </div>
    </form>
  );
}

function Paste() {
  const { session, snap, target, select } = useTargets();
  const projectId = useWorkspace((s) => s.projectId);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const parsed = useMemo(() => parseBibtex(text), [text]);
  const existing = useMemo(() => new Set(snap.items.map((i) => i.key)), [snap]);

  // duplicate keys get a letter suffix, like the server's lookup does
  const plan = useMemo(() => {
    const used = new Set(existing);
    return parsed.entries.map((e) => {
      let key = e.key;
      if (used.has(key)) { for (const s of "bcdefghijklmnopqrstuvwxyz") if (!used.has(`${e.key}${s}`)) { key = `${e.key}${s}`; break; } }
      used.add(key);
      return { e, key, renamed: key !== e.key };
    });
  }, [parsed, existing]);

  const add = async () => {
    if (!plan.length || busy) return;
    setBusy(true);
    try {
      const chunks = plan.map(({ e, key }) => {
        const src = text.slice(e.range.from, e.range.to);
        if (key === e.key) return src;
        const local = parseBibtex(src).entries[0]!;
        return applyEdits(src, updateEntryEdits(src, local, { key }));
      });
      const strings = text.match(/@string\s*[{(][^@]*?[})]\s*(?=@|$)/gi) ?? [];
      const target0 = target;
      const existingText = textOf(session, target0) ?? "";
      const needStrings = strings.filter((s) => !existingText.includes(s.trim()));
      await addEntryText(session, projectId, target0, [...needStrings.map((s) => s.trim()), ...chunks].join("\n\n"));
      useBibUi.getState().set({ dialog: null });
      if (plan[0]) revealItem({ path: target0, key: plan[0].key });
      notifyAdded(plan.map((p) => p.key), target0, snap.hasBibliography, session);
    } catch (e) {
      toast.error("Could not add the entries", e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  };

  return (
    <div className="bibadd__body">
      <label className="field"><span className="field__label">BibTeX</span>
        <textarea className="input bibf__area bibf__mono bibadd__paste" value={text} onChange={(e) => setText(e.target.value)} rows={8} autoFocus spellCheck={false}
          placeholder={"@article{key,\n  title = {…},\n  author = {…},\n  year = {2024},\n}"} />
        <span className="field__hint">From Google Scholar, Zotero, a publisher page or another .bib file. Several entries at once are fine.</span>
      </label>
      {text.trim() && (
        <div className="bibadd__found" aria-live="polite">
          {plan.length === 0 && parsed.errors.length === 0 && <p className="bibadd__none">No BibTeX entries found yet.</p>}
          {plan.length > 0 && <p className="bibadd__count">{plan.length} entr{plan.length > 1 ? "ies" : "y"} found</p>}
          <ul className="bibadd__list">
            {plan.map(({ e, key, renamed }) => (
              <li key={e.range.from}><code>{key}</code> <span className="bibadd__ltitle">{e.fields.find((f) => f.key === "title")?.value.replace(/[{}]/g, "") ?? typeLabel(e.type)}</span>{renamed && <span className="badge badge--warn" title={`${e.key} already exists`}>renamed</span>}</li>
            ))}
          </ul>
          {parsed.errors.map((er, i) => <p key={i} className="field__error">{er.message}</p>)}
        </div>
      )}
      {plan.length > 0 && select}
      <div className="bibf__foot">
        <button type="button" className="btn" onClick={() => useBibUi.getState().set({ dialog: null })}>Cancel</button>
        <button type="button" className={`btn btn--primary${busy ? " is-busy" : ""}`} disabled={!plan.length} onClick={() => void add()}>Add {plan.length > 1 ? `${plan.length} entries` : "entry"}</button>
      </div>
    </div>
  );
}

function notifyAdded(keys: string[], target: string, hasBibliography: boolean, session: ReturnType<typeof useSession>) {
  const first = keys[0]!;
  toastPush(keys.length > 1 ? `Added ${keys.length} references` : `Added ${first}`,
    hasBibliography ? `In ${target}.` : `In ${target}. Add #bibliography("${target}") to show citations.`,
    hasBibliography ? { label: `Cite @${first}`, run: () => insertCitation(first) } : { label: "Add #bibliography", run: () => addBibliographyCall(session, target) });
}

const toastPush = (title: string, detail: string, action: { label: string; run(): void }) => useToasts.getState().push({ kind: "success", title, detail, action }, 7000);
