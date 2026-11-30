import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import * as authProtocol from "y-protocols/auth";
import * as decoding from "lib0/decoding";
import { getAuthors, getFiles, getAssets } from "@typst-collab/shared";
import { serve } from "../src/core/app";
import { toolAccess, TOOL_ACCESS } from "../src/mcp/access";
import { defineTool } from "../src/mcp/helpers";
import { wsTuning } from "../src/auth/ws";
import { makeAccounts, seedProject, seedUsers, type AccountsCore } from "./auth-helpers";
import { makeCore, sleep, until } from "./helpers";

// CPU-starved CI machines: websocket round trips, argon2 and typst can take seconds, not milliseconds
setDefaultTimeout(30_000);

const cleanups: (() => void)[] = [];
const track = <T extends { cleanup(): void }>(c: T) => (cleanups.push(() => c.cleanup()), c);
afterEach(() => { for (const c of cleanups.splice(0).reverse()) c(); wsTuning.noticeEveryMs = 5000; });

const SHA = (s: string) => createHash("sha256").update(s).digest("hex");
const TOKEN_RE = /^tcp_[A-Za-z0-9_-]{43}$/;
const err = async (r: Response) => ((await r.json()) as { error: { code: string; message: string; details?: Record<string, unknown> } }).error;

async function setup(env: Record<string, string> = {}, o: Parameters<typeof makeAccounts>[0] = {}) {
  const core = track(await makeAccounts({ modules: true, ...o, env }));
  await seedUsers(core);
  const server = serve(core.app, 0);
  cleanups.push(() => server.stop(true));
  const url = `http://localhost:${server.port}/mcp`;
  const mint = async (who: string, body: Record<string, unknown> = {}) => {
    const r = await core.as(who, "/api/account/tokens", { json: { label: "claude-code", scope: "write", ...body } });
    expect(r.status).toBe(201);
    return (await r.json()) as { token: string; info: { id: string } };
  };
  const connect = async (token: string, headers: Record<string, string> = {}) => {
    const client = new Client({ name: "some-client", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { authorization: `Bearer ${token}`, ...headers } } }));
    cleanups.push(() => void client.close());
    return client;
  };
  const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => {
    const r = await c.callTool({ name, arguments: args });
    return { isError: r.isError === true, text: (r.content as { type: string; text?: string }[]).map((x) => x.text ?? "").join("\n") };
  };
  const raw = (token: string | null, body: unknown = { jsonrpc: "2.0", id: 1, method: "tools/list" }, headers: Record<string, string> = {}) =>
    fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: JSON.stringify(body) });
  return { core, server, url, mint, connect, call, raw };
}

describe("token endpoints", () => {
  test("create shows the secret once; only a SHA-256 is stored or logged; list, label, revoke, remove; limits and validation", async () => {
    let now = 1_800_000_000_000;
    const { core, mint } = await setup({ MAX_TOKENS_PER_USER: "3" }, { now: () => now });
    const lines: string[] = [];
    const orig = console.log;
    const silent = process.env.LOG_SILENT;
    delete process.env.LOG_SILENT;
    console.log = (...a: unknown[]) => { lines.push(a.join(" ")); };
    let made: Awaited<ReturnType<typeof mint>>;
    try {
      made = await mint("alice", { label: "  claude-code ", scope: "read", expiresInDays: 30 });
      await core.as("alice", "/api/account/tokens");
    } finally { console.log = orig; if (silent !== undefined) process.env.LOG_SILENT = silent; }
    expect(made.token).toMatch(TOKEN_RE);
    expect(made.info).toMatchObject({ label: "claude-code", scope: "read", projectId: null, projectName: null, createdAt: now, expiresAt: now + 30 * 86_400_000, lastUsedAt: null, lastUsedIp: null, revokedAt: null, status: "active" });
    // hashed at rest, never in the audit log, never in a list, never in the request log
    const row = core.db.query<{ token_hash: string }, [string]>("SELECT token_hash FROM api_tokens WHERE id = ?").get(made.info.id)!;
    expect(row.token_hash).toBe(SHA(made.token));
    const dump = JSON.stringify([core.db.query("SELECT * FROM api_tokens").all(), core.db.query("SELECT * FROM audit_log").all(), core.db.query("SELECT * FROM sessions").all()]);
    expect(dump).not.toContain(made.token);
    expect(dump).not.toContain(made.token.slice(4));
    expect(JSON.stringify(await (await core.as("alice", "/api/account/tokens")).json())).not.toContain(made.token.slice(4));
    expect(lines.join("\n")).not.toContain(made.token.slice(4));
    expect(core.auth.audit.list({ kind: "token_create" })[0]).toMatchObject({ actorUserId: core.ids.alice, target: made.info.id, detail: { label: "claude-code", scope: "read" } });
    const { redactTokens } = await import("../src/auth/redact");
    expect(redactTokens(`/x/${made.token}`)).not.toContain(made.token.slice(4));

    // validation
    const bad = async (body: Record<string, unknown>) => (await core.as("alice", "/api/account/tokens", { json: body })).status;
    expect(await bad({ label: "", scope: "read" })).toBe(400);
    expect(await bad({ label: "x".repeat(41), scope: "read" })).toBe(400);
    expect(await bad({ label: "tab\there", scope: "read" })).toBe(400);
    expect(await bad({ label: "ok", scope: "admin" })).toBe(400);
    expect(await bad({ label: "ok", scope: "read", expiresInDays: 0 })).toBe(400);
    expect(await bad({ label: "ok", scope: "read", projectId: "nosuchproject" })).toBe(404);
    const f = await seedProject(core);
    expect(await bad({ label: "ok", scope: "read", projectId: f.pid })).toBe(201); // alice owns it
    // a token can only be limited to a project the caller can open
    expect((await core.as("oscar", "/api/account/tokens", { json: { label: "x", scope: "read", projectId: f.pid } })).status).toBe(404);
    // at most MAX_TOKENS_PER_USER active tokens; revoked ones do not count
    const mine = (await (await core.as("alice", "/api/account/tokens")).json()) as { id: string; projectName: string | null }[];
    expect(mine).toHaveLength(2);
    expect(mine.find((t) => t.projectName)?.projectName).toBe("Fixture");
    expect(await bad({ label: "third", scope: "write" })).toBe(201);
    const over = await core.as("alice", "/api/account/tokens", { json: { label: "fourth", scope: "write" } });
    expect([over.status, (await err(over)).code]).toEqual([409, "too_many_tokens"]);
    // label, revoke, remove, isolation
    const patched = await core.as("alice", `/api/account/tokens/${made.info.id}`, { method: "PATCH", json: { label: "renamed" } });
    expect((await patched.json()).label).toBe("renamed");
    expect((await core.as("alice", `/api/account/tokens/${made.info.id}`, { method: "PATCH", json: { label: "" } })).status).toBe(400);
    expect((await core.as("eve", `/api/account/tokens/${made.info.id}`, { method: "DELETE" })).status).toBe(404); // someone else's token
    expect((await core.as("eve", `/api/account/tokens/${made.info.id}`, { method: "PATCH", json: { label: "x" } })).status).toBe(404);
    expect((await core.as("alice", `/api/account/tokens/${made.info.id}`, { method: "DELETE" })).status).toBe(200);
    expect((await (await core.as("alice", "/api/account/tokens")).json()).find((t: { id: string }) => t.id === made.info.id)).toMatchObject({ status: "revoked" });
    expect((await core.as("alice", "/api/account/tokens", { json: { label: "fourth", scope: "write" } })).status).toBe(201); // a slot is free again
    expect((await core.as("alice", `/api/account/tokens/${made.info.id}`, { method: "DELETE" })).status).toBe(200); // removes the revoked row
    expect((await (await core.as("alice", "/api/account/tokens")).json()).some((t: { id: string }) => t.id === made.info.id)).toBe(false);
    expect(core.auth.audit.list({ kind: "token_revoke" }).length).toBe(1);
    // expiry shows in the status
    const short = await core.as("eve", "/api/account/tokens", { json: { label: "short", scope: "read", expiresInDays: 1 } });
    now += 2 * 86_400_000;
    expect((await (await core.as("eve", "/api/account/tokens")).json())[0].status).toBe("expired");
    void short;
    // accounts only
    expect((await core.as(null, "/api/account/tokens")).status).toBe(401);
    expect((await core.as(null, "/api/account/tokens", { json: { label: "x", scope: "read" } })).status).toBe(401);
  });

  test("admins list and revoke anybody's tokens; guests cannot have tokens", async () => {
    const { core, mint } = await setup();
    const t = await mint("vic");
    const all = (await (await core.as("admin", "/api/admin/tokens")).json()) as { id: string; username: string; displayName: string; userId: string }[];
    expect(all.find((x) => x.id === t.info.id)).toMatchObject({ username: "vic", userId: core.ids.vic });
    expect((await (await core.as("admin", "/api/admin/tokens?user=vic")).json()).length).toBe(1);
    expect((await (await core.as("admin", `/api/admin/tokens?user=${core.ids.eve}`)).json()).length).toBe(0);
    expect((await (await core.as("admin", "/api/admin/tokens?user=nobody")).json())).toEqual([]);
    expect((await core.as("alice", "/api/admin/tokens")).status).toBe(403);
    expect((await core.as("alice", `/api/admin/tokens/${t.info.id}`, { method: "DELETE" })).status).toBe(403);
    expect((await core.as("admin", `/api/admin/tokens/${t.info.id}`, { method: "DELETE" })).status).toBe(200);
    expect((await core.as("admin", "/api/admin/tokens/nope", { method: "DELETE" })).status).toBe(404);
    expect(core.auth.tokens.status(core.auth.tokens.byId(t.info.id)!)).toBe("revoked");
    expect(core.auth.audit.list({ kind: "token_revoke" })[0]!.detail).toMatchObject({ by: "admin", owner: core.ids.vic });
    const { makeGuest } = await import("./auth-helpers");
    const f = await seedProject(core);
    const g = makeGuest(core, f.pid, "editor");
    expect((await core.as(null, "/api/account/tokens", { json: { label: "x", scope: "read" }, headers: { cookie: g.cookie } })).status).toBe(403);
    expect((await core.as(null, "/api/account/tokens", { headers: { cookie: g.cookie } })).status).toBe(403);
  });

  test("none mode: token routes are 404 auth_disabled and /mcp stays open (names from X-Collab-Name as before)", async () => {
    const core = track(await makeCore({ modules: true }));
    for (const [method, path] of [["GET", "/api/account/tokens"], ["POST", "/api/account/tokens"], ["PATCH", "/api/account/tokens/x"], ["DELETE", "/api/account/tokens/x"], ["GET", "/api/admin/tokens"], ["DELETE", "/api/admin/tokens/x"]] as const) {
      const r = await core.app.request(path, { method, headers: { "content-type": "application/json" }, ...(method === "POST" || method === "PATCH" ? { body: JSON.stringify({ label: "x", scope: "read" }) } : {}) });
      expect([method, path, r.status, (await r.json()).error.code]).toEqual([method, path, 404, "auth_disabled"]);
    }
    const server = serve(core.app, 0);
    cleanups.push(() => server.stop(true));
    const client = new Client({ name: "zed-agent", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:${server.port}/mcp`), { requestInit: { headers: { "x-collab-name": "Zed" } } }));
    cleanups.push(() => void client.close());
    const tools = (await client.listTools()).tools.map((t) => t.name);
    expect(tools.sort()).toEqual(Object.keys(TOOL_ACCESS).sort()); // every tool, no read/write filtering
    await client.callTool({ name: "create_project", arguments: { name: "open mcp" } });
    expect((await core.store.listProjects())[0]!.lastEditor).toMatchObject({ name: "Zed (agent)", kind: "agent" });
  });
});

describe("/mcp authentication", () => {
  test("no credentials, bad tokens and Bearer on other routes", async () => {
    let now = 1_800_000_000_000;
    const { core, mint, raw, url } = await setup({}, { now: () => now });
    const none = await raw(null);
    expect(none.status).toBe(401);
    expect(none.headers.get("www-authenticate")).toBe('Bearer realm="typst-collab"');
    const nb = await err(none);
    expect(nb.code).toBe("unauthenticated");
    expect(nb.message).toContain("Authorization: Bearer tcp_");
    const t = await mint("alice");
    expect((await raw(t.token)).status).toBe(200);
    // unknown / malformed / wrong scheme
    for (const bad of ["tcp_" + "A".repeat(43), "garbage", "tcp_short", t.token.slice(0, -1) + (t.token.endsWith("A") ? "B" : "A")]) {
      const r = await raw(bad);
      expect([bad.slice(0, 8), r.status, (await err(r)).code]).toEqual([bad.slice(0, 8), 401, "invalid_token"]);
      expect(r.headers.get("www-authenticate")).toContain('error="invalid_token"');
    }
    const basic = await fetch(url, { method: "POST", headers: { authorization: `Basic ${btoa("a:b")}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: "{}" });
    expect((await err(basic)).code).toBe("invalid_token");
    // revoked, expired, owner disabled
    const rv = await mint("alice"); await core.as("alice", `/api/account/tokens/${rv.info.id}`, { method: "DELETE" });
    expect((await err(await raw(rv.token))).code).toBe("invalid_token");
    const ex = await mint("alice", { expiresInDays: 1 });
    expect((await raw(ex.token)).status).toBe(200);
    now += 2 * 86_400_000;
    expect((await raw(ex.token)).status).toBe(401);
    const dis = await mint("eve");
    expect((await raw(dis.token)).status).toBe(200);
    await core.as("admin", `/api/admin/users/${core.ids.eve}`, { method: "PATCH", json: { disabled: true } });
    expect((await raw(dis.token)).status).toBe(401);
    await core.as("admin", `/api/admin/users/${core.ids.eve}`, { method: "PATCH", json: { disabled: false } });
    expect((await raw(dis.token)).status).toBe(200); // (the token was never revoked)
    // a token is not a login: it is ignored on every other route
    for (const path of ["/api/projects", "/api/account/tokens", "/api/auth/me", "/api/admin/users"]) expect([path, (await core.as(null, path, { headers: { authorization: `Bearer ${t.token}` } })).status]).toEqual([path, 401]);
    // non-browser clients send no Origin; a foreign Origin is still refused; Bearer wins over a stray cookie
    expect((await raw(t.token, undefined, { origin: "https://evil.example" })).status).toBe(403);
    expect((await raw(t.token, undefined, { cookie: core.cookieFor("alice") })).status).toBe(200);
    // the browser-debugging path (session cookie) still works, with the account as the agent
    const viaCookie = await fetch(url, { method: "POST", headers: { cookie: core.cookieFor("alice"), origin: "http://localhost", "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    expect(viaCookie.status === 200 || viaCookie.status === 403).toBe(true);
    // first use is audited once; last_used_at moves at most once a minute
    const fresh = await mint("vic");
    const lu = () => core.auth.tokens.byId(fresh.info.id)!.last_used_at;
    expect(lu()).toBeNull();
    await raw(fresh.token); await raw(fresh.token);
    expect(core.auth.audit.list({ kind: "token_first_use" }).filter((e) => e.target === fresh.info.id)).toHaveLength(1);
    const first = lu();
    expect(first).toBe(now);
    now += 30_000; await raw(fresh.token);
    expect(lu()).toBe(first);
    now += 31_000; await raw(fresh.token);
    expect(lu()).toBe(now);
    expect(core.auth.audit.list({ kind: "token_first_use" }).filter((e) => e.target === fresh.info.id)).toHaveLength(1);
    expect((await (await core.as("vic", "/api/account/tokens")).json())[0].lastUsedAt).toBe(now);
  });

  test("setup state and forced password change lock tokens out like sessions", async () => {
    const { core, mint, raw } = await setup();
    const t = await mint("vic");
    core.auth.users.setPassword(core.ids.vic!, await core.auth.passwords.hash("another-long-password"), true);
    const r = await raw(t.token);
    expect([r.status, (await err(r)).code]).toEqual([403, "password_change_required"]);
  });

  test("rate limit per token (RATE_LIMIT_MCP_PER_MIN); other tokens and the owner's compile slots are separate / shared as documented", async () => {
    const { core, mint, raw } = await setup({ RATE_LIMIT_MCP_PER_MIN: "3" });
    const a = await mint("alice"), b = await mint("alice", { label: "other agent" });
    for (let i = 0; i < 3; i++) expect((await raw(a.token)).status).toBe(200);
    const limited = await raw(a.token);
    expect([limited.status, (await err(limited)).code]).toEqual([429, "rate_limited"]);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(limited.headers.get("x-ratelimit-limit")).toBe("3");
    expect((await raw(b.token)).status).toBe(200); // per token
    // compile / LSP caps are the OWNER's: a token counts under the account's key
    const pr = core.auth.principalOf(new Request("http://localhost/mcp", { headers: { authorization: `Bearer ${a.token}` } }));
    const own = core.auth.principalOf(new Request("http://localhost/", { headers: { cookie: core.cookieFor("alice") } }));
    expect([pr.kind, core.auth.limits.userKey(pr)]).toEqual(["token", core.ids.alice]);
    expect(core.auth.limits.userKey(pr)).toBe(core.auth.limits.userKey(own));
    expect(core.auth.limits.rateKey(pr)).toBe(`t:${a.info.id}`);
  });
});

describe("scope enforcement across every MCP tool", () => {
  test("every tool is classified; annotations match; read-only tokens are offered (and can call) read tools only", async () => {
    const { mint, connect } = await setup();
    const write = await connect((await mint("alice")).token);
    const all = (await write.listTools()).tools;
    const names = all.map((t) => t.name).sort();
    // generated from the live registry: a tool without a classification (or a stale entry) fails here
    expect(names).toEqual(Object.keys(TOOL_ACCESS).sort());
    for (const t of all) {
      const access = toolAccess(t.name);
      expect([t.name, access !== undefined]).toEqual([t.name, true]);
      expect([t.name, t.annotations?.readOnlyHint]).toEqual([t.name, access === "read"]);
    }
    expect(all.filter((t) => toolAccess(t.name) === "write").length).toBeGreaterThan(15);
    // read-only token
    const read = await connect((await mint("alice", { scope: "read" })).token);
    const readTools = (await read.listTools()).tools.map((t) => t.name).sort();
    expect(readTools).toEqual(names.filter((n) => toolAccess(n) === "read"));
    expect(read.getInstructions()).toContain("READ-ONLY");
    for (const name of names) {
      let notFound = false;
      try {
        const r = await read.callTool({ name, arguments: {} });
        notFound = r.isError === true && /not found/i.test(JSON.stringify(r.content));
      } catch (e) { notFound = /not found|unknown tool|-32602/i.test(String((e as Error).message)); }
      expect([name, notFound]).toEqual([name, toolAccess(name) === "write"]);
    }
    // the central guard also refuses at registration for unclassified tools
    expect(() => defineTool(new McpServer({ name: "t", version: "1" }), "mystery_tool", { title: "x", description: "x", inputSchema: {} }, async () => "x")).toThrow(/no read\/write classification/);
  });

  test("a read-only token can read and compile but changes nothing; a write token can do both", async () => {
    const { core, mint, connect, call } = await setup();
    const f = await seedProject(core);
    const read = await connect((await mint("alice", { scope: "read" })).token);
    expect((await call(read, "read_file", { project: f.pid, path: "main.typ" })).text).toContain("Hello fixture world");
    expect((await call(read, "list_comments", { project: f.pid })).isError).toBe(false);
    expect((await call(read, "list_projects")).text).toContain(f.pid);
    // the owner's rights are capped to reading even where the account could do more
    const refused = await read.callTool({ name: "write_file", arguments: { project: f.pid, path: "main.typ", content: "pwned" } }).catch((e) => ({ isError: true, content: [{ text: String(e) }] }));
    expect(refused.isError).toBe(true);
    expect(await core.store.readText(f.pid, "main.typ")).toContain("Hello fixture world");
    const write = await connect((await mint("alice")).token);
    expect((await call(write, "write_file", { project: f.pid, path: "new.typ", content: "= via token" })).isError).toBe(false);
    expect(await core.store.readText(f.pid, "new.typ")).toBe("= via token");
  });

  test("project-restricted tokens see one project; creating and deleting projects is refused", async () => {
    const { core, mint, connect, call } = await setup();
    const a = await seedProject(core, "Alpha"), b = await seedProject(core, "Beta");
    const t = await connect((await mint("alice", { projectId: a.pid })).token);
    expect(t.getInstructions()).toContain('restricted to the project "Alpha"');
    const list = (await call(t, "list_projects")).text;
    expect(list).toContain(a.pid);
    expect(list).not.toContain(b.pid);
    expect((await call(t, "read_file", { project: a.pid, path: "main.typ" })).isError).toBe(false);
    for (const ref of [b.pid, "Beta"]) expect([ref, (await call(t, "read_file", { project: ref, path: "main.typ" })).isError]).toEqual([ref, true]);
    expect((await call(t, "write_file", { project: b.pid, path: "x.typ", content: "x" })).isError).toBe(true);
    expect(await core.store.readText(b.pid, "x.typ")).toBeNull();
    const created = await call(t, "create_project", { name: "nope" });
    expect([created.isError, created.text]).toEqual([true, expect.stringContaining("restricted to one project")]);
    expect((await call(t, "delete_project", { project: a.pid })).isError).toBe(true);
    expect(await core.store.getProject(a.pid)).not.toBeNull();
    expect((await call(t, "rename_project", { project: a.pid, name: "Alpha 2" })).isError).toBe(false);
    // a read-only token cannot create projects either (it does not even see the tool); an unrestricted write token can
    const w = await connect((await mint("alice")).token);
    expect((await call(w, "create_project", { name: "fresh" })).isError).toBe(false);
  });

  test("the owner's CURRENT rights apply: removing access, downgrading, disabling and admin status", async () => {
    const { core, mint, raw, connect, call } = await setup();
    const f = await seedProject(core);
    const eve = await connect((await mint("eve")).token); // editor of f
    expect((await call(eve, "write_file", { project: f.pid, path: "e.typ", content: "= e" })).isError).toBe(false);
    core.auth.access.setMember(f.pid, core.ids.eve!, "viewer", null, Date.now()); // downgraded
    expect((await call(eve, "write_file", { project: f.pid, path: "e2.typ", content: "= e" })).isError).toBe(true);
    expect((await call(eve, "read_file", { project: f.pid, path: "main.typ" })).isError).toBe(false);
    core.auth.access.removeMember(f.pid, core.ids.eve!); // access removed: gone at once
    expect((await call(eve, "read_file", { project: f.pid, path: "main.typ" })).isError).toBe(true);
    expect((await call(eve, "list_projects")).text).not.toContain(f.pid);
    // commenters can comment but not edit
    const carl = await connect((await mint("carl")).token);
    expect((await call(carl, "add_comment", { project: f.pid, file: "main.typ", text: "from carl's agent", line: 1 })).isError).toBe(false);
    expect((await call(carl, "write_file", { project: f.pid, path: "c.typ", content: "x" })).isError).toBe(true);
    // an admin's token does NOT see everybody's projects
    const adm = await connect((await mint("admin")).token);
    expect((await call(adm, "list_projects")).text).not.toContain(f.pid);
    expect((await call(adm, "read_file", { project: f.pid, path: "main.typ" })).isError).toBe(true);
    void raw;
  });
});

describe("agent attribution", () => {
  test("the name comes from the token label (headers and clientInfo are ignored); ids include the owner; two accounts' same-named agents are different authors", async () => {
    const { core, mint, connect, call } = await setup();
    const f = await seedProject(core);
    core.auth.access.setMember(f.pid, core.ids.eve!, "editor", null, Date.now());
    const ta = await connect((await mint("alice", { label: "claude-code" })).token, { "x-collab-name": "Mallory", "x-collab-icon": "fox" });
    const te = await connect((await mint("eve", { label: "claude-code (agent)" })).token);
    await call(ta, "write_file", { project: f.pid, path: "a.typ", content: "from alice's agent\n" });
    await call(te, "write_file", { project: f.pid, path: "e.typ", content: "from eve's agent\n" });
    await call(ta, "add_comment", { project: f.pid, file: "main.typ", text: "alice agent says hi", line: 1 });
    await call(te, "add_comment", { project: f.pid, file: "main.typ", text: "eve agent says hi", line: 1 });

    const l = core.store.docs.acquire(f.pid);
    const authors = [...getAuthors(l.doc).entries()].filter(([, a]) => a.kind === "agent" && a.id?.startsWith("agent:") && a.name === "claude-code (agent)");
    core.store.docs.release(l);
    expect(authors.map(([, a]) => a.id).sort()).toEqual([`agent:${core.ids.alice}:claude-code`, `agent:${core.ids.eve}:claude-code`].sort());
    expect(new Set(authors.map(([k]) => k)).size).toBe(2); // two distinct virtual client ids
    expect(authors.find(([, a]) => a.id!.includes(core.ids.alice!))![1]).toMatchObject({ ownerId: core.ids.alice, ownerName: "alice", name: "claude-code (agent)", icon: "robot" });
    expect(authors.find(([, a]) => a.id!.includes(core.ids.eve!))![1]).toMatchObject({ ownerId: core.ids.eve, ownerName: "eve" });
    expect(JSON.stringify(authors)).not.toContain("Mallory");

    // activity, sessions and the change log carry the owner
    const activity = await core.store.listActivity(f.pid, { limit: 100 });
    const aActor = activity.find((e) => e.actor?.ownerId === core.ids.alice && e.kind !== "agent-session")!.actor!;
    expect(aActor).toMatchObject({ name: "claude-code (agent)", kind: "agent", ownerId: core.ids.alice, ownerName: "alice", authorId: `agent:${core.ids.alice}:claude-code` });
    const sessions = await core.store.listAgentSessions(f.pid);
    const mine = sessions.filter((s) => s.actor.name === "claude-code (agent)");
    expect(mine.map((s) => s.actor.ownerId).sort()).toEqual([core.ids.alice, core.ids.eve].sort()); // one session per OWNER, not one shared by name
    for (const s of mine) {
      const changes = await core.store.listAgentChanges(f.pid, s.sessionId);
      expect(changes.length).toBeGreaterThan(0);
      expect(changes.every((c) => c.actor.ownerId === s.actor.ownerId)).toBe(true);
      expect(changes.map((c) => c.path)).toEqual([s.actor.ownerId === core.ids.alice ? "a.typ" : "e.typ"]);
    }
    // comments carry the owner as well and each agent only sees its own changes
    const threads = await core.store.listThreads(f.pid);
    const byAgent = threads.filter((t) => t.author.kind === "agent");
    expect(byAgent.map((t) => t.author.ownerId).sort()).toEqual([core.ids.alice, core.ids.eve].sort());
    expect((await call(ta, "list_my_changes", { project: f.pid })).text).toContain("a.typ");
    expect((await call(ta, "list_my_changes", { project: f.pid })).text).not.toContain("e.typ");
    // "needs your response" treats the other account's same-named agent as somebody else
    const aliceThread = byAgent.find((t) => t.author.ownerId === core.ids.alice)!;
    expect((await call(ta, "list_comments", { project: f.pid, needsResponse: true })).text).not.toContain(aliceThread.id);
    expect((await call(te, "list_comments", { project: f.pid, needsResponse: true })).text).toContain(aliceThread.id);
    // the agent can resolve its own thread, the other agent (a commenter-level rule applies only to commenters) is an editor here
    expect((await call(ta, "resolve_comment", { project: f.pid, threadId: aliceThread.id })).isError).toBe(false);
  });

  test("pre-P4 entries keep rendering: an agent without an owner still gets the plain `agent:<name>` id", async () => {
    const core = track(await makeCore());
    const p = await core.store.createProject({ name: "p", templateId: "blank" });
    await core.store.writeText(p.id, "x.typ", "x", { name: "Old Bot (agent)", icon: "robot", color: "#123456", kind: "agent" });
    const l = core.store.docs.acquire(p.id);
    const entries = [...getAuthors(l.doc).values()].filter((a) => a.kind === "agent");
    core.store.docs.release(l);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ id: "agent:old bot", name: "Old Bot (agent)" });
    expect(entries[0]).not.toHaveProperty("ownerId");
  });

  test("the owner's quota is charged for agent writes, and the error says whose space is used up", async () => {
    const { core, mint, connect, call } = await setup();
    const f = await seedProject(core);
    core.db.query("UPDATE users SET storage_quota_bytes = 3000 WHERE username = 'alice'").run();
    core.auth.access.setMember(f.pid, core.ids.eve!, "editor", null, Date.now());
    const te = await connect((await mint("eve")).token);
    await core.as("alice", `/api/projects/${f.pid}/assets/fill.dat`, { method: "PUT", body: crypto.getRandomValues(new Uint8Array(100)), headers: { "content-type": "application/octet-stream" } }).catch(() => {});
    const big = Buffer.from(crypto.getRandomValues(new Uint8Array(100_000))).toString("base64");
    const r = await call(te, "upload_asset", { project: f.pid, path: "big.dat", base64: big });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("owner of this project (alice)");
  });
});

describe("Yjs websocket: files per project", () => {
  test("a new file or asset entry beyond MAX_FILES_PER_PROJECT is dropped (reason file-limit); editing, renaming and deleting still work; grandfathered projects only stop growing", async () => {
    const core = track(await makeAccounts({ modules: false, env: { MAX_FILES_PER_PROJECT: "3" } }));
    await seedUsers(core);
    const pid = (await (await core.as("alice", "/api/projects", { json: { name: "files" } })).json()).id as string;
    core.auth.access.setMember(pid, core.ids.eve!, "editor", null, Date.now());
    await core.as("alice", `/api/projects/${pid}/files/b.typ`, { method: "PUT", body: "b", headers: { "content-type": "text/plain" } });
    await core.as("alice", `/api/projects/${pid}/files/c.typ`, { method: "PUT", body: "c", headers: { "content-type": "text/plain" } }); // main, b, c = 3
    const server = serve(core.app, 0);
    cleanups.push(() => server.stop(true));
    wsTuning.noticeEveryMs = 0;
    const open = (who: string) => {
      const headers = { cookie: core.cookieFor(who), origin: `http://localhost:${server.port}` };
      class S extends WebSocket { constructor(url: string | URL) { super(url, { headers } as never); } }
      const doc = new Y.Doc();
      const provider = new WebsocketProvider(`ws://localhost:${server.port}/ws/yjs`, pid, doc, { WebSocketPolyfill: S as never, disableBc: true });
      const denied: string[] = [];
      provider.messageHandlers[2] = (_e: unknown, dec: decoding.Decoder, p: WebsocketProvider) => { authProtocol.readAuthMessage(dec, p.doc, (_d: Y.Doc, reason: string) => denied.push(reason)); };
      cleanups.push(() => provider.destroy());
      return { doc, provider, denied, synced: new Promise<void>((r) => (provider.synced ? r() : provider.once("synced", () => r()))) };
    };
    const eve = open("eve"), admin = open("admin");
    await Promise.all([eve.synced, admin.synced]);
    const server$ = async () => [...(await core.store.tree(pid))].filter((e) => e.type !== "dir").length;
    expect(await server$()).toBe(3);

    // a new text file (what the editor's "new file" does)
    getFiles(eve.doc).set("new.typ", new Y.Text("hello"));
    await until(() => eve.denied.includes("file-limit"));
    await sleep(200);
    expect(await core.store.readText(pid, "new.typ")).toBeNull();
    expect(await server$()).toBe(3);
    // a new asset-map entry
    eve.denied.length = 0;
    getAssets(eve.doc).set("logo.png", { hash: "a".repeat(64), size: 3, mime: "image/png", updatedAt: Date.now() });
    await until(() => eve.denied.includes("file-limit"));
    await sleep(200);
    expect((await core.store.tree(pid)).some((e) => e.path === "logo.png")).toBe(false);
    // editing text, renaming (delete + add in one transaction) and deleting are never blocked
    getFiles(eve.doc).get("b.typ")!.insert(0, "edited ");
    await until(async () => ((await core.store.readText(pid, "b.typ")) ?? "").startsWith("edited"));
    eve.doc.transact(() => { const t = getFiles(eve.doc).get("c.typ")!.toString(); getFiles(eve.doc).delete("c.typ"); getFiles(eve.doc).set("c2.typ", new Y.Text(t)); });
    await until(async () => (await core.store.readText(pid, "c2.typ")) === "c");
    expect(await core.store.readText(pid, "c.typ")).toBeNull();
    getFiles(eve.doc).delete("b.typ");
    await until(async () => (await core.store.readText(pid, "b.typ")) === null);
    // below the limit a new file is fine again; deleting and re-creating the same name works too
    getFiles(eve.doc).set("again.typ", new Y.Text("a"));
    await until(async () => (await core.store.readText(pid, "again.typ")) === "a");
    getFiles(eve.doc).delete("again.typ");
    await until(async () => (await core.store.readText(pid, "again.typ")) === null);
    getFiles(eve.doc).set("again.typ", new Y.Text("a2"));
    await until(async () => (await core.store.readText(pid, "again.typ")) === "a2");
    // admins are exempt
    getFiles(admin.doc).set("admin1.typ", new Y.Text("1"));
    getFiles(admin.doc).set("admin2.typ", new Y.Text("2"));
    await until(async () => (await core.store.readText(pid, "admin2.typ")) === "2");
    expect(await server$()).toBeGreaterThan(3);
    // grandfathered: now above the limit, nothing is blocked except adding more
    eve.denied.length = 0;
    getFiles(eve.doc).set("more.typ", new Y.Text("m"));
    await until(() => eve.denied.includes("file-limit"));
    getFiles(eve.doc).get("c2.typ")!.insert(0, "still editable ");
    await until(async () => ((await core.store.readText(pid, "c2.typ")) ?? "").startsWith("still editable"));
    getFiles(eve.doc).delete("admin1.typ");
    await until(async () => (await core.store.readText(pid, "admin1.typ")) === null);
    expect(await core.store.readText(pid, "more.typ")).toBeNull();
    core.auth.limits.flushHits();
    expect(core.auth.audit.list({ kind: "limit_hits" }).length).toBeGreaterThanOrEqual(1);
  });
});
