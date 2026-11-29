import { useState } from "react";
import { Check, Copy, ShieldOff } from "lucide-react";
import { Dialog } from "~/ui/Dialog";
import { useAuth } from "~/lib/auth";
import { api } from "~/lib/api";
import { useAsync } from "~/lib/useAsync";
import "./mcp.css";

type Client = "claude-code" | "claude-desktop" | "cursor" | "generic";

const NAMES: Record<Client, string> = { "claude-code": "Claude Code", "claude-desktop": "Claude Desktop", cursor: "Cursor", generic: "Any MCP client" };

function snippet(client: Client, url: string): { lang: string; code: string; note: string } {
  switch (client) {
    case "claude-code":
      return { lang: "shell", code: `claude mcp add --transport http typst-collab ${url}`, note: "Run this once in a terminal. Add --scope user to make it available in every project." };
    case "claude-desktop":
      return {
        lang: "json",
        code: JSON.stringify({ mcpServers: { "typst-collab": { command: "npx", args: ["-y", "mcp-remote", url, ...(url.startsWith("http://") ? ["--allow-http"] : [])] } } }, null, 2),
        note: "Add to claude_desktop_config.json, then restart Claude Desktop. (mcp-remote bridges Desktop to a remote HTTP server.)",
      };
    case "cursor":
      return { lang: "json", code: JSON.stringify({ mcpServers: { "typst-collab": { url } } }, null, 2), note: "Add to ~/.cursor/mcp.json, or to .cursor/mcp.json inside a project." };
    default:
      return { lang: "text", code: `Endpoint:   ${url}\nTransport:  Streamable HTTP (stateless)\nAuth:       none`, note: "Point any client that speaks MCP over Streamable HTTP at this endpoint." };
  }
}

export function ConnectDialog({ open, onClose, projectId, projectName }: { open: boolean; onClose(): void; projectId: string; projectName: string }) {
  const config = useAsync(() => (open ? api.config() : Promise.resolve(null)), [open]);
  const [client, setClient] = useState<Client>("claude-code");
  const url = config.data?.mcpUrl ?? `${location.origin}/mcp`;
  const s = snippet(client, url);
  const accounts = useAuth((a) => a.mode === "accounts");

  return (
    <Dialog
      open={open} onClose={onClose} width={640} title="Connect an AI agent"
      description="Agents edit this project live through MCP. You see their cursor and changes as they happen, like another collaborator."
    >
      <div className="mcp-tabs segmented" role="tablist" aria-label="Client">
        {(Object.keys(NAMES) as Client[]).map((c) => <button key={c} type="button" role="tab" aria-selected={client === c} onClick={() => setClient(c)}>{NAMES[c]}</button>)}
      </div>
      {accounts ? (
        <div className="mcp-warn" role="note" style={{ background: "var(--accent-soft)", color: "var(--accent-strong)" }}>
          <ShieldOff size={15} aria-hidden="true" />
          <span>This instance has accounts, so an agent has to sign in with a personal access token. Creating tokens is not available yet; it arrives in a later update. The endpoint is <code>{url}</code>.</span>
        </div>
      ) : (<>
        <p className="mcp-note">{s.note}</p>
        <CodeBlock code={s.code} />
      </>)}
      <div className="mcp-facts">
        <div className="mcp-fact"><span className="mcp-fact__k">This project</span><span className="mcp-fact__v">Tell the agent “<strong>{projectName}</strong>” or id <code>{projectId}</code></span></div>
        <div className="mcp-fact"><span className="mcp-fact__k">Can do</span><span className="mcp-fact__v">Read and edit files, create projects, compile, see rendered pages, manage versions</span></div>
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
