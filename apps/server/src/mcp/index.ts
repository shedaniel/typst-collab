import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { AGENT_ICON, IDENTITY_COLORS, type ClientIdentity } from "@typst-collab/shared";
import type { Context } from "hono";
import { authOf } from "../auth";
import { scopedContext } from "../auth/scoped";
import type { Principal } from "../auth/types";
import type { AppContext, Mount } from "../context";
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

/**
 * accounts mode: the agent acts as the signed-in account (`<display name> (agent)`); client-supplied names / headers are not trusted.
 * (Per-token agent names and `agent:<userId>:<name>` author ids come with API tokens in P4.)
 */
export function accountAgentIdentity(p: Principal): ClientIdentity {
  const name = `${p.name} (agent)`;
  return { name, icon: AGENT_ICON, color: IDENTITY_COLORS[hash(name) % IDENTITY_COLORS.length]!, kind: "agent", userId: p.userId, ip: p.identity.ip };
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
    const actor = accounts ? accountAgentIdentity(principal) : agentIdentity(ctx, req, serverEnv);
    if (!accounts) rememberClient(actor.ip, body);
    // accounts mode: tools only ever see (and may only change) what this account may; none mode: unrestricted as before
    const deps: McpDeps = { ctx: accounts ? scopedContext(ctx, auth, principal) : ctx, actor, publicBase: publicBase(ctx, req) };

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
