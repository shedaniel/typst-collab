import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Bot, KeyRound, Pencil, Plus } from "lucide-react";
import type { ApiTokenInfo } from "@typst-collab/shared";
import { Dialog } from "~/ui/Dialog";
import { Tip } from "~/ui/Tooltip";
import { confirmDialog } from "~/ui/confirm";
import { toast } from "~/lib/toasts";
import { ApiError, errorMessage } from "~/lib/api";
import { ipsVisible } from "~/lib/auth";
import { absoluteTime } from "~/lib/time";
import { tokenApi } from "./authApi";
import { SCOPE_TEXT, buildNewToken, emptyTokenForm, tokenLine, type TokenForm } from "./tokens";
import { TokenFields, TokenSecret } from "./TokenParts";

/** The token's name, editable in place (`PATCH /api/account/tokens/:id`): the agent shows up under the new name for future writes. */
function TokenName({ t, onSaved }: { t: ApiTokenInfo; onSaved(): void }) {
  const [editing, setEditing] = useState(false); const [v, setV] = useState(t.label); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const save = async (e?: FormEvent) => {
    e?.preventDefault();
    const r = buildNewToken({ ...emptyTokenForm(v), label: v });
    if (!r.ok) { setErr(r.error); return; }
    if (r.body.label === t.label) { setEditing(false); return; }
    setBusy(true); setErr(null);
    try { await tokenApi.rename(t.id, r.body.label); toast.success("Token renamed", "Agents using it show up under the new name from now on."); setEditing(false); onSaved(); }
    catch (x) { setErr(tokenErrorMessage(x)); } finally { setBusy(false); }
  };
  if (!editing) return <><b>{t.label}</b>{t.status === "active" && <Tip label="Rename"><button type="button" className="icon-btn icon-btn--sm" aria-label={`Rename ${t.label}`} onClick={() => { setV(t.label); setErr(null); setEditing(true); }}><Pencil size={12} /></button></Tip>}</>;
  return (
    <form className="tok__rename" onSubmit={(e) => void save(e)}>
      <input className="input" value={v} maxLength={40} autoFocus aria-label="Token name" onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") setEditing(false); }} />
      <button type="submit" className="btn btn--sm btn--primary" disabled={busy}>Save</button>
      <button type="button" className="btn btn--sm btn--ghost" onClick={() => setEditing(false)}>Cancel</button>
      {err && <span className="field__error" role="alert">{err}</span>}
    </form>
  );
}

export function tokenErrorMessage(e: unknown): string {
  if (e instanceof ApiError && e.code === "too_many_tokens") return "You already have the most active tokens allowed. Revoke one you no longer use first.";
  return errorMessage(e);
}

function CreateTokenDialog({ open, onClose, onCreated }: { open: boolean; onClose(): void; onCreated(): void }) {
  const [form, setForm] = useState<TokenForm>(emptyTokenForm());
  const [secret, setSecret] = useState<{ token: string; scope: TokenForm["scope"] } | null>(null);
  const [error, setError] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  // the secret is dropped with the dialog: nothing of it survives closing
  useEffect(() => { if (!open) { setSecret(null); setForm(emptyTokenForm()); setError(null); setBusy(false); } }, [open]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const r = buildNewToken(form);
    if (!r.ok) { setError(r.error); return; }
    setBusy(true); setError(null);
    try { const c = await tokenApi.create(r.body); setSecret({ token: c.token, scope: c.info.scope }); onCreated(); }
    catch (x) { setError(tokenErrorMessage(x)); }
    finally { setBusy(false); }
  };
  return (
    <Dialog open={open} onClose={onClose} title={secret ? "Your new token" : "New agent token"} width={520}
      description={secret ? "Copy it now. This is the only time it is shown." : "A token lets an AI agent work in your projects through MCP, as you, with the limits you choose."}
      footer={secret ? <button type="button" className="btn btn--primary" onClick={onClose}>Done</button> : <><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="submit" form="create-token" className="btn btn--primary" disabled={busy}><KeyRound size={14} />{busy ? "Creating…" : "Create token"}</button></>}>
      {secret ? <TokenSecret token={secret.token} scope={secret.scope} /> : (
        <form id="create-token" className="acct__form" style={{ maxWidth: "none" }} onSubmit={(e) => void submit(e)} noValidate>
          <TokenFields form={form} set={(p) => setForm((f) => ({ ...f, ...p }))} idp="nt" />
          {error && <p className="field__error" role="alert">{error}</p>}
        </form>
      )}
    </Dialog>
  );
}

/** `/account`: the agent tokens of this account. */
export function TokensCard() {
  const [list, setList] = useState<ApiTokenInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const load = useCallback(() => { tokenApi.list().then((l) => { setList(l); setError(null); }, (e) => setError(errorMessage(e))); }, []);
  useEffect(load, [load]);
  const showIp = ipsVisible();
  const revoke = async (t: ApiTokenInfo) => {
    const ok = await confirmDialog({ title: `Revoke “${t.label}”?`, message: t.status === "active" ? "Anything using this token is signed out at once: its next request is refused. This can’t be undone." : "It is removed from the list.", confirmLabel: t.status === "active" ? "Revoke token" : "Remove", danger: true });
    if (!ok) return;
    try { await tokenApi.revoke(t.id); toast.success(t.status === "active" ? "Token revoked" : "Removed"); load(); } catch (e) { toast.error("Couldn’t revoke the token", errorMessage(e)); }
  };
  return (
    <section className="acct__card" id="tokens" aria-labelledby="acct-agents">
      <h2 id="acct-agents" style={{ display: "flex", alignItems: "center", gap: 6 }}><Bot size={14} aria-hidden="true" />Agent tokens</h2>
      <p className="acct__note">AI agents connect to your projects over MCP with a token. They work as you, with the scope and project you choose here, and show up as “name (agent)” next to your name.</p>
      {error && <p className="field__error" role="alert">{error}</p>}
      {!list && !error && <p className="acct__note">Loading…</p>}
      {list && list.length === 0 && <p className="acct__note">No tokens yet.</p>}
      <ul className="tok" aria-label="Agent tokens">
        {list?.map((t) => (
          <li key={t.id} className={`tok__row${t.status === "active" ? "" : " is-off"}`}>
            <div className="tok__main">
              <div className="tok__head"><TokenName t={t} onSaved={load} /><span className={`rolechip rolechip--${t.scope === "write" ? "editor" : "viewer"}`}>{SCOPE_TEXT[t.scope].label}</span>{t.status !== "active" && <span className={`rolechip rolechip--${t.status === "expired" ? "commenter" : "disabled"}`}>{t.status === "expired" ? "Expired" : "Revoked"}</span>}</div>
              <small>{t.projectName ? `Only “${t.projectName}”` : t.projectId ? "One project" : "All your projects"} · <span>created {absoluteTime(t.createdAt)}</span> · {tokenLine(t)}{showIp && t.lastUsedIp ? ` from ${t.lastUsedIp}` : ""}</small>
            </div>
            <button type="button" className="btn btn--sm" onClick={() => void revoke(t)}>{t.status === "active" ? "Revoke" : "Remove"}</button>
          </li>
        ))}
      </ul>
      <div><button type="button" className="btn" onClick={() => setCreating(true)}><Plus size={14} />New token</button></div>
      <CreateTokenDialog open={creating} onClose={() => setCreating(false)} onCreated={load} />
    </section>
  );
}
