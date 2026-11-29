import { useEffect, useState } from "react";
import { Check, Copy, KeyRound, ShieldOff } from "lucide-react";
import { Dialog } from "~/ui/Dialog";
import { Link } from "react-router-dom";
import { useAuth } from "~/lib/auth";
import { api } from "~/lib/api";
import { useAsync } from "~/lib/useAsync";
import { tokenApi } from "~/features/auth/authApi";
import { tokenErrorMessage } from "~/features/auth/TokensCard";
import { TokenFields, TokenSecret } from "~/features/auth/TokenParts";
import { CLIENT_LABEL, CLIENT_NAMES, SCOPE_TEXT, buildNewToken, emptyTokenForm, snippet, type Client, type TokenForm } from "~/features/auth/tokens";
import "./mcp.css";

/**
 * Connect an AI agent. Without accounts it is the open endpoint, as before. With accounts the agent needs a token: this dialog
 * creates one for the open project, shows it once, and puts the real token into the ready-to-copy setup for each client.
 * The token is component state only: it is dropped when the dialog closes and never reaches storage, a URL or a log.
 */
export function ConnectDialog({ open, onClose, projectId, projectName }: { open: boolean; onClose(): void; projectId: string; projectName: string }) {
  const config = useAsync(() => (open ? api.config() : Promise.resolve(null)), [open]);
  const [client, setClient] = useState<Client>("claude-code");
  const url = config.data?.mcpUrl ?? `${location.origin}/mcp`;
  const accounts = useAuth((a) => a.mode === "accounts" && !a.guest);
  const [form, setForm] = useState<TokenForm>(() => ({ ...emptyTokenForm(CLIENT_LABEL["claude-code"]), projectId }));
  const [labelTouched, setLabelTouched] = useState(false);
  const [secret, setSecret] = useState<{ token: string; scope: TokenForm["scope"] } | null>(null);
  const [error, setError] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const s = snippet(client, url, secret?.token, accounts);

  useEffect(() => {
    setSecret(null); setError(null); setBusy(false); setLabelTouched(false);
    setForm({ ...emptyTokenForm(CLIENT_LABEL[client]), projectId: open ? projectId : "" });
  }, [open, projectId]); // eslint-disable-line react-hooks/exhaustive-deps -- reset with the dialog; the client is read on open
  // the default name follows the chosen client until the person types their own
  const pick = (c: Client) => { setClient(c); if (!labelTouched && !secret) setForm((f) => ({ ...f, label: CLIENT_LABEL[c] })); };

  const create = async () => {
    const r = buildNewToken(form);
    if (!r.ok) { setError(r.error); return; }
    setBusy(true); setError(null);
    try { const c = await tokenApi.create(r.body); setSecret({ token: c.token, scope: c.info.scope }); }
    catch (x) { setError(tokenErrorMessage(x)); }
    finally { setBusy(false); }
  };

  return (
    <Dialog
      open={open} onClose={onClose} width={640} title="Connect an AI agent"
      description="Agents edit this project live through MCP. You see their cursor and changes as they happen, like another collaborator."
    >
      <div className="mcp-tabs segmented" role="tablist" aria-label="Client">
        {(Object.keys(CLIENT_NAMES) as Client[]).map((c) => <button key={c} type="button" role="tab" aria-selected={client === c} onClick={() => pick(c)}>{CLIENT_NAMES[c]}</button>)}
      </div>
      {accounts && !secret && (
        <form className="mcp-token" onSubmit={(e) => { e.preventDefault(); void create(); }} noValidate aria-label="Create a token">
          <h3 className="mcp-token__h"><KeyRound size={14} aria-hidden="true" />1. Create a token for the agent</h3>
          <p className="mcp-note">This instance has accounts, so an agent signs in with a personal token. It works as you, with only what you allow here.</p>
          <TokenFields form={form} set={(p) => { if (p.label !== undefined) setLabelTouched(true); setForm((f) => ({ ...f, ...p })); }} idp="cd" lockedProject={{ id: projectId, name: projectName }} />
          {error && <p className="field__error" role="alert">{error}</p>}
          <div><button type="submit" className="btn btn--primary" disabled={busy}><KeyRound size={14} />{busy ? "Creating…" : "Create token and show the setup"}</button></div>
          <p className="mcp-note">Already have a token? Use it in the setup below instead of the placeholder, or <Link to="/account#tokens" onClick={onClose}>manage your tokens</Link>.</p>
        </form>
      )}
      {accounts && secret && <TokenSecret token={secret.token} scope={secret.scope} />}
      {accounts && <h3 className="mcp-token__h">{secret ? "2. Add it to your client" : "Setup (with a placeholder until you create a token)"}</h3>}
      <p className="mcp-note">{s.note}</p>
      <CodeBlock code={s.code} />
      {accounts && secret && <p className="mcp-note"><strong>{SCOPE_TEXT[secret.scope].label}.</strong> {SCOPE_TEXT[secret.scope].what}</p>}
      <div className="mcp-facts">
        <div className="mcp-fact"><span className="mcp-fact__k">This project</span><span className="mcp-fact__v">Tell the agent “<strong>{projectName}</strong>” or id <code>{projectId}</code></span></div>
        <div className="mcp-fact"><span className="mcp-fact__k">Can do</span><span className="mcp-fact__v">{accounts ? (secret ? SCOPE_TEXT[secret.scope].what : "Read only tokens read and compile; read and write tokens also edit, comment and manage versions") : "Read and edit files, create projects, compile, see rendered pages, manage versions"}</span></div>
        {config.data?.typstVersion && <div className="mcp-fact"><span className="mcp-fact__k">Typst</span><span className="mcp-fact__v tnum">{config.data.typstVersion} · server {config.data.version}</span></div>}
      </div>
      {!accounts && <p className="mcp-warn"><ShieldOff size={15} aria-hidden="true" /> There is no authentication. Anyone who can reach this address can use it, so keep it on a trusted network.</p>}
    </Dialog>
  );
}

function CodeBlock({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(code).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1600); });
  };
  return (
    <div className="codeblock">
      <pre className="codeblock__pre"><code>{code}</code></pre>
      <button type="button" className="btn btn--sm codeblock__copy" onClick={copy} aria-live="polite">{copied ? <><Check size={13} /> Copied</> : <><Copy size={13} /> Copy</>}</button>
    </div>
  );
}
