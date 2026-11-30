import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { AGENT_ICON, IDENTITY_COLORS, type ClientIdentity } from "@typst-collab/shared";
import type { Context } from "hono";
import { authOf } from "../auth";
import { scopedContext } from "../auth/scoped";
import { accountAgentIdentity } from "../auth/agents";
import type { AppContext, Mount } from "../context";
import { RateLimitedError } from "../core/errors";
import { log } from "../core/log";
import type { McpDeps } from "./helpers";
import { createMcpServer } from "./server";

const MAX_BODY_BYTES = 64 * 1024 * 1024;
const REMEMBERED_CLIENTS = 500;

/**
 * Stateless transport: clientInfo is only sent in `initialize`, which is a separate request from the tool calls.
 * Remember the last announced client name per IP so later calls can still be attributed.
 */
const clientNamesByIp = new Map<string, string>();

function rememberClient(ip: string | undefined, body: unknown): void {
  const messages = Array.isArray(body) ? body : [body];
  for (const m of messages) {
    const msg = m as { method?: string; params?: { clientInfo?: { name?: unknown } } } | null;
    const name = msg?.method === "initialize" ? msg.params?.clientInfo?.name : undefined;
    if (ip && typeof name === "string" && name.trim()) {
      clientNamesByIp.delete(ip);
      clientNamesByIp.set(ip, name.trim().slice(0, 40));
      if (clientNamesByIp.size > REMEMBERED_CLIENTS) clientNamesByIp.delete(clientNamesByIp.keys().next().value!);
    }
  }
}

function hash(s: string): number {
  let h = 0;
  for (const ch of s) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return h;
}

/** Identity shown in presence and recorded in version history for writes made through MCP. */
export function agentIdentity(ctx: AppContext, req: Request, server: unknown): ClientIdentity {
  const base = ctx.identityFromRequest(req, server);
  const named = req.headers.has("x-collab-name");
  const ua = req.headers.get("user-agent")?.split(/[\s/]/)[0]?.slice(0, 40);
  const raw = named ? base.name : ((base.ip && clientNamesByIp.get(base.ip)) ?? ua ?? "MCP client");
  const name = /\(agent\)\s*$/i.test(raw) ? raw : `${raw} (agent)`;
  const color = req.headers.has("x-collab-color") ? base.color : IDENTITY_COLORS[hash(name) % IDENTITY_COLORS.length]!;
  return { name, icon: AGENT_ICON, color, kind: "agent", ip: base.ip };
}

function publicBase(ctx: AppContext, req: Request): string {
  if (ctx.config.publicUrl) return ctx.config.publicUrl.replace(/\/+$/, "");
  const proto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  const url = new URL(req.url);
  const host = req.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ?? req.headers.get("host") ?? url.host;
  return `${proto ?? url.protocol.replace(":", "")}://${host}`;
}

const jsonRpcError = (c: Context, status: 400 | 405 | 413, code: number, message: string, headers: Record<string, string> = {}) =>
  c.json({ jsonrpc: "2.0", error: { code, message }, id: null }, status, headers);

export const mount: Mount = (app, ctx) => {
  app.post("/mcp", async (c) => {
    const req = c.req.raw;
    if (Number(req.headers.get("content-length")) > MAX_BODY_BYTES) return jsonRpcError(c, 413, -32000, "Payload too large");
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return jsonRpcError(c, 400, -32700, "Parse error: invalid JSON");
    }

    const serverEnv = (c.env as { server?: unknown } | undefined)?.server;
    const auth = authOf(ctx);
    const principal = auth.principalOf(req, serverEnv);
    const accounts = auth.mode === "accounts";
    if (accounts) auth.require(principal, "authenticated"); // the route guard already did; keeps this handler safe on its own
    // accounts mode: the agent is named after the API token's label (never after headers or clientInfo) and works for the token's owner;
    // a session cookie (browser debugging) gives "<display name> (agent)"
    const actor = accounts ? (principal.kind === "token" ? principal.identity : accountAgentIdentity({ id: principal.userId!, displayName: principal.name }, null, principal.identity.ip)) : agentIdentity(ctx, req, serverEnv);
    if (!accounts) rememberClient(actor.ip, body);
    // accounts mode: tools only ever see (and may only change) what this account may; none mode: unrestricted as before
    const restricted = principal.kind === "token" && principal.tokenProjectId ? await ctx.store.getProject(principal.tokenProjectId) : null;
    const deps: McpDeps = {
      ctx: accounts ? scopedContext(ctx, auth, principal) : ctx, actor, publicBase: publicBase(ctx, req),
      heavyHit: accounts ? () => {
        const max = auth.config.limits.rateLimitHeavyPerMin;
        if (max <= 0 || !auth.limits.enforced()) return;
        const r = auth.rates.hit(`heavy:${auth.limits.rateKey(principal)}`, max, 60_000);
        if (!r.ok) { auth.limits.noteHit("rate_limit_heavy", principal.userId ?? null); throw new RateLimitedError(`Too many heavy requests (compile, export, regex search). Try again in ${r.retryAfterSec} seconds.`, r.retryAfterSec, "rate_limited_heavy"); }
      } : undefined,
      signExportLink: accounts ? (projectId, purpose, file, params) => {
        const link = auth.exportLinks.sign(projectId, purpose, file, params);
        auth.audit.log({ kind: "export_link", actorUserId: principal.userId, ip: principal.ip, target: projectId, detail: { purpose, expiresAt: link.expiresAt, via: principal.kind, ...(principal.tokenId ? { tokenId: principal.tokenId } : {}) } });
        return link;
      } : undefined,
      scope: principal.kind === "token" ? principal.tokenScope : "write", restrictedProject: principal.kind === "token" && principal.tokenProjectId ? (restricted?.name ?? principal.tokenProjectId) : undefined,
    };

    const server = createMcpServer(deps);
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    try {
      await server.connect(transport);
      return await transport.handleRequest(req, { parsedBody: body });
    } catch (e) {
      log.error("mcp request failed", { error: e });
      return jsonRpcError(c, 400, -32603, "Internal error");
    } finally {
      void server.close().catch(() => undefined);
    }
  });

  // Stateless server: no standalone SSE stream to open and no session to terminate.
  const notSupported = (c: Context) => jsonRpcError(c, 405, -32000, "This MCP server is stateless: use POST", { Allow: "POST" });
  app.get("/mcp", notSupported);
  app.delete("/mcp", notSupported);
};
