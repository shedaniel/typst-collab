import { useEffect, useState } from "react";
import type { ProjectSummary, TokenScope } from "@typst-collab/shared";
import { api } from "~/lib/api";
import { SCOPE_TEXT, TOKEN_EXPIRY, TOKEN_LABEL_MAX, type TokenForm } from "./tokens";

/** The fields of a new token. `lockedProject` fixes the project (the Connect dialog creates a token for the open project). */
export function TokenFields({ form, set, idp, lockedProject, showProject = true }: { form: TokenForm; set(p: Partial<TokenForm>): void; idp: string; lockedProject?: { id: string; name: string } | null; showProject?: boolean }) {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  useEffect(() => { if (showProject && !lockedProject) api.projects().then(setProjects, () => setProjects([])); }, [showProject, lockedProject]);
  return (
    <>
      <div className="field">
        <label className="field__label" htmlFor={`${idp}-label`}>Name</label>
        <input id={`${idp}-label`} className="input" value={form.label} maxLength={TOKEN_LABEL_MAX} onChange={(e) => set({ label: e.target.value })} placeholder="claude-code" autoComplete="off" spellCheck={false} />
      </div>
      <fieldset className="quota__fs">
        <legend className="field__label">Access</legend>
        {(["write", "read"] as TokenScope[]).map((s) => (
          <label key={s} className="set__opt"><input type="radio" name={`${idp}-scope`} checked={form.scope === s} onChange={() => set({ scope: s })} /><span><b>{SCOPE_TEXT[s].label}</b><small>{SCOPE_TEXT[s].what}</small></span></label>
        ))}
      </fieldset>
      {showProject && (
        <div className="field">
          <label className="field__label" htmlFor={`${idp}-proj`}>Projects</label>
          {lockedProject
            ? <select id={`${idp}-proj`} className="input" value={form.projectId} onChange={(e) => set({ projectId: e.target.value })}><option value={lockedProject.id}>Only “{lockedProject.name}”</option><option value="">All my projects</option></select>
            : <select id={`${idp}-proj`} className="input" value={form.projectId} onChange={(e) => set({ projectId: e.target.value })}><option value="">All my projects</option>{projects.map((p) => <option key={p.id} value={p.id}>Only “{p.name}”</option>)}</select>}
        </div>
      )}
      <div className="field">
        <label className="field__label" htmlFor={`${idp}-exp`}>Expires</label>
        <select id={`${idp}-exp`} className="input" value={form.expires} onChange={(e) => set({ expires: e.target.value })}>{TOKEN_EXPIRY.map((e) => <option key={e.id} value={e.id}>{e.id === "never" ? "Never" : `In ${e.label}`}</option>)}</select>
      </div>
    </>
  );
}

/** One line holding a value that is shown once: click selects it all, "Copy" turns into "Copied" in place. */
export function SecretLine({ value, label, copyLabel = "Copy" }: { value: string; label: string; copyLabel?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="secret__line">
      <input className="secret__val" readOnly value={value} aria-label={label} spellCheck={false} onFocus={(e) => e.currentTarget.select()} onClick={(e) => e.currentTarget.select()} />
      <button type="button" className="tbtn" onClick={() => { void navigator.clipboard?.writeText(value).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 2000); }, () => undefined); }} aria-live="polite">{copied ? "Copied" : copyLabel}</button>
    </div>
  );
}

/** A token, once. It lives only in the component that holds it (state), never in storage, a URL or a log. */
export function TokenSecret({ token }: { token: string; scope?: TokenScope }) {
  return (
    <div className="secret" aria-label="New token">
      <SecretLine value={token} label="Token" />
      <p className="acct__note">Shown once. Anyone with it can act as you.</p>
    </div>
  );
}
