import { useEffect, useState } from "react";
import { Check, Copy, KeyRound, TriangleAlert } from "lucide-react";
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
        <label className="field__label" htmlFor={`${idp}-label`}>Name <span className="share__opt">(the agent shows up as “name (agent)”)</span></label>
        <input id={`${idp}-label`} className="input" value={form.label} maxLength={TOKEN_LABEL_MAX} onChange={(e) => set({ label: e.target.value })} placeholder="For example: claude-code" autoComplete="off" spellCheck={false} />
      </div>
      <fieldset className="quota__fs">
        <legend className="field__label">What it may do</legend>
        {(["write", "read"] as TokenScope[]).map((s) => (
          <label key={s} className="set__opt"><input type="radio" name={`${idp}-scope`} checked={form.scope === s} onChange={() => set({ scope: s })} /><span><b>{SCOPE_TEXT[s].label}</b><small>{SCOPE_TEXT[s].what}</small></span></label>
        ))}
      </fieldset>
      {showProject && (
        <div className="field">
          <label className="field__label" htmlFor={`${idp}-proj`}>Which projects</label>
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

/** A token, once. It lives only in the component that holds it (state), never in storage, a URL or a log. */
export function TokenSecret({ token, scope }: { token: string; scope: TokenScope }) {
  const [copied, setCopied] = useState(false);
  return (
    <section className="tok__secret" aria-label="New token">
      <div className="share__created-head"><KeyRound size={15} aria-hidden="true" /><b>Token created</b><span>{SCOPE_TEXT[scope].label}</span></div>
      <div className="temp__box">
        <textarea className="share__url" readOnly rows={2} value={token} aria-label="Token" onFocus={(e) => e.currentTarget.select()} />
        <button type="button" className="btn btn--sm btn--primary" onClick={() => { void navigator.clipboard?.writeText(token).then(() => setCopied(true)); }}>{copied ? <Check size={13} /> : <Copy size={13} />}{copied ? "Copied" : "Copy token"}</button>
      </div>
      <p className="tok__warn" role="note"><TriangleAlert size={14} aria-hidden="true" /><span>This is shown once and can’t be shown again. Treat it like a password: anyone who has it can act as you{scope === "write" ? ", including editing your projects" : ", reading your projects"}. Don’t paste it into a chat, a repository or a screenshot. If it leaks, revoke it on your account page.</span></p>
    </section>
  );
}
