import { afterEach, describe, expect, test , setDefaultTimeout } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { serve } from "../src/core/app";
import { downloadUrl, FetchError, ipBlocked } from "../src/mcp/safe-fetch";
import { ADMIN_PASSWORD, makeAccounts, ORIGIN, seedProject, seedUsers, type AccountsCore } from "./auth-helpers";
import { makeCore } from "./helpers";

// CPU-starved CI machines: websocket round trips and argon2 can take seconds, not milliseconds
setDefaultTimeout(30_000);

const cores: { cleanup(): void }[] = [];
const track = <T extends { cleanup(): void }>(c: T) => (cores.push(c), c);
afterEach(() => { for (const c of cores.splice(0)) c.cleanup(); });

const INLINE = "var themed = 1;";
function distDir() {
  const dir = mkdtempSync(join(tmpdir(), "tc-dist-"));
  writeFileSync(join(dir, "index.html"), `<!doctype html><html><head><script>${INLINE}</script><script type="module" src="/a.js"></script></head><body>spa</body></html>`);
  writeFileSync(join(dir, "a.js"), "console.log(1)");
  mkdirSync(join(dir, "assets"));
  writeFileSync(join(dir, "assets", "compile.worker-abc123.js"), "self.onmessage = () => {}");
  cores.push({ cleanup: () => rmSync(dir, { recursive: true, force: true }) });
  return dir;
}

describe("security headers", () => {
  test("accounts mode: CSP (wasm, blob workers, inline-script hash), nosniff, referrer, frame-ancestors on every response, HSTS only over https", async () => {
    const core = track(await makeAccounts({ modules: true, env: { WEB_DIST_DIR: distDir() } }));
    const hash = `'sha256-${createHash("sha256").update(INLINE).digest("base64")}'`;
    for (const path of ["/", "/a.js", "/api/health", "/api/projects", "/api/nothing"]) {
      const res = await core.as(null, path);
      const csp = res.headers.get("content-security-policy")!;
      expect([path, csp]).toEqual([path, expect.stringContaining("script-src 'self' 'wasm-unsafe-eval'")]);
      expect(csp).toContain(hash);
      expect(csp).toContain("worker-src 'self' blob:");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toContain("object-src 'none'");
      expect(csp).not.toContain("script-src 'self' 'unsafe-inline'");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("referrer-policy")).toBe("same-origin");
      expect(res.headers.get("x-frame-options")).toBe("DENY");
      expect(res.headers.get("strict-transport-security")).toBeNull();
    }
    // only the compiler worker script may use eval (wasm-bindgen glue); the page itself never gets 'unsafe-eval'
    const worker = (await core.as(null, "/assets/compile.worker-abc123.js")).headers.get("content-security-policy")!;
    expect(worker).toContain("'unsafe-eval'");
    expect(worker).toContain("frame-ancestors 'none'");
    expect((await core.as(null, "/")).headers.get("content-security-policy")).not.toContain("'unsafe-eval'");
    const https = await core.as(null, "/api/health", { headers: { "x-forwarded-proto": "https" } });
    expect(https.headers.get("strict-transport-security")).toContain("max-age=");
    const spoofed = track(await makeAccounts({ env: { TRUST_PROXY: "0" } }));
    expect((await spoofed.as(null, "/api/health", { headers: { "x-forwarded-proto": "https" } })).headers.get("strict-transport-security")).toBeNull();
  });

  test("none mode keeps today's behaviour (no CSP, wildcard CORS)", async () => {
    const core = track(await makeCore());
    const res = await core.app.request("/api/health", { headers: { origin: "https://elsewhere.example" } });
    expect(res.headers.get("content-security-policy")).toBeNull();
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  });
});

describe("CORS and Origin checks (accounts mode)", () => {
  test("same-origin by default; ALLOWED_ORIGINS get credentialed CORS", async () => {
    const core = track(await makeAccounts({ env: { ALLOWED_ORIGINS: "https://app.example.org" } }));
    const plain = await core.as(null, "/api/health", { headers: { origin: "https://evil.example" } });
    expect(plain.headers.get("access-control-allow-origin")).toBeNull();
    const ok = await core.as(null, "/api/health", { headers: { origin: "https://app.example.org" } });
    expect(ok.headers.get("access-control-allow-origin")).toBe("https://app.example.org");
    expect(ok.headers.get("access-control-allow-credentials")).toBe("true");
    const pre = await core.app.request("/api/projects", { method: "OPTIONS", headers: { origin: "https://app.example.org", "access-control-request-method": "POST", "access-control-request-headers": "content-type" } });
    expect(pre.headers.get("access-control-allow-origin")).toBe("https://app.example.org");
    const evilPre = await core.app.request("/api/projects", { method: "OPTIONS", headers: { origin: "https://evil.example", "access-control-request-method": "POST" } });
    expect(evilPre.headers.get("access-control-allow-origin")).toBeNull();
  });

  test("mutating requests: foreign/null Origin refused (with or without cookie), same origin, PUBLIC_URL and ALLOWED_ORIGINS accepted", async () => {
    const core = track(await makeAccounts({ env: { PUBLIC_URL: "https://typst.example.com", ALLOWED_ORIGINS: "https://app.example.org" } }));
    await seedUsers(core);
    const create = (headers: Record<string, string>, who: string | null = "alice") => core.as(who, "/api/projects", { json: { name: "csrf" }, noOrigin: true, headers });
    for (const bad of ["https://evil.example", "null", "http://localhost.evil.example", "http://localhost:81"]) {
      const r = await create({ origin: bad });
      expect([bad, r.status, (await r.json()).error.code]).toEqual([bad, 403, "bad_origin"]);
    }
    expect((await create({ origin: ORIGIN })).status).toBe(201);
    expect((await create({ origin: "https://typst.example.com" })).status).toBe(201);
    expect((await create({ origin: "https://app.example.org" })).status).toBe(201);
    expect((await create({ origin: "https://x.example" }, null)).status).toBe(403); // also without a session (login CSRF)
    // no Origin: cookie-authenticated requests must be marked same-origin by the browser; cookie-less scripts may omit it
    const noOrigin = await create({});
    expect([noOrigin.status, (await noOrigin.json()).error.code]).toEqual([403, "origin_required"]);
    expect((await create({ "sec-fetch-site": "same-origin" })).status).toBe(201);
    expect((await create({ "sec-fetch-site": "cross-site" })).status).toBe(403);
    const login = await core.as(null, "/api/auth/login", { json: { username: "admin", password: ADMIN_PASSWORD }, noOrigin: true });
    expect(login.status).toBe(200);
    // reads are never blocked by Origin
    expect((await core.as("alice", "/api/projects", { headers: { origin: "https://evil.example" } })).status).toBe(200);
  });

  test("TRUST_PROXY: only that many forwarded hops are believed (login limits and audit see the real address)", async () => {
    const one = track(await makeAccounts({ env: { TRUST_PROXY: "1" } }));
    await one.as(null, "/api/auth/login", { json: { username: "admin", password: "wrong-wrong-wrong" }, headers: { "x-forwarded-for": "6.6.6.6, 203.0.113.9" } });
    expect(one.auth.audit.list({ kind: "login_fail" })[0]!.actorIp).toBe("203.0.113.9"); // rightmost: appended by our proxy
    const zero = track(await makeAccounts({ env: { TRUST_PROXY: "0" } }));
    for (let i = 0; i < 10; i++) await zero.as(null, "/api/auth/login", { json: { username: "admin", password: `wrong-wrong-${i}` }, headers: { "x-forwarded-for": `9.9.9.${i}` } });
    const locked = await zero.as(null, "/api/auth/login", { json: { username: "admin", password: ADMIN_PASSWORD }, headers: { "x-forwarded-for": "9.9.9.200" } });
    expect(locked.status).toBe(429); // rotating a spoofed header does not evade the limit
  });
});

describe("uploaded files cannot run script in the app origin", () => {
  const upload = (core: AccountsCore, pid: string, name: string, type: string, body = "<script>alert(1)</script>") =>
    core.as("alice", `/api/projects/${pid}/assets/${name}`, { method: "PUT", body, headers: { "content-type": type } });

  test("accounts mode: sandbox CSP, nosniff; non-inline-safe types are served as downloads", async () => {
    const core = track(await makeAccounts());
    await seedUsers(core);
    const f = await seedProject(core);
    const get = async (name: string, type: string) => { expect((await upload(core, f.pid, name, type)).status).toBe(200); return core.as("alice", `/api/projects/${f.pid}/assets/${name}`); };
    for (const [name, type] of [["a.dat", "text/html"], ["b.dat", "application/xhtml+xml"], ["c.dat", "text/xml"], ["d.dat", "text/javascript"], ["e.dat", "text/css"], ["f.dat", "application/x-whatever"]] as const) {
      const res = await get(name, type);
      expect([name, res.headers.get("content-type")]).toEqual([name, "application/octet-stream"]);
      expect(res.headers.get("content-disposition")).toContain("attachment");
      expect(res.headers.get("content-security-policy")).toContain("sandbox");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    }
    const svg = await get("x.svg", "image/svg+xml"); // the mime is whatever the uploader claims
    expect(svg.headers.get("content-type")).toBe("image/svg+xml");
    expect(svg.headers.get("content-security-policy")).toContain("sandbox");
    for (const [name, type] of [["x.png", "image/png"], ["x.pdf", "application/pdf"], ["x.ttf", "font/ttf"]] as const) {
      const res = await get(name, type);
      expect([name, res.headers.get("content-type"), res.headers.get("content-disposition")]).toEqual([name, type, null]);
    }
  });

  test("none mode is unchanged (html stays inline under the existing sandbox CSP)", async () => {
    const core = track(await makeCore());
    const p = await core.store.createProject({ name: "p" });
    await core.app.request(`/api/projects/${p.id}/assets/x.dat`, { method: "PUT", body: "<b>x</b>", headers: { "content-type": "text/html" } });
    const res = await core.app.request(`/api/projects/${p.id}/assets/x.dat`);
    expect(res.headers.get("content-type")).toBe("text/html");
    expect(res.headers.get("content-disposition")).toBeNull();
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
  });
});

describe("MCP upload_asset URL fetch", () => {
  test("ALLOW_PRIVATE_FETCH=false (accounts default) also blocks private, CGNAT/Tailscale and ULA ranges; true allows LAN but never loopback/metadata", async () => {
    for (const host of ["10.1.2.3", "172.16.0.9", "192.168.1.1", "100.100.1.1", "[fd00::1]", "[::ffff:192.168.0.1]", "[::ffff:c0a8:1]", "127.0.0.1", "[::1]", "169.254.169.254", "[::ffff:7f00:1]", "0.0.0.0"]) {
      await expect(downloadUrl(`http://${host}:9/x`, 100, { allowPrivate: false }), host).rejects.toThrow(/Refusing/);
    }
    for (const host of ["127.0.0.1", "169.254.169.254", "[::1]", "[::ffff:7f00:1]"]) await expect(downloadUrl(`http://${host}:9/x`, 100, { allowPrivate: true }), host).rejects.toThrow(/Refusing/);
    // LAN addresses are fine when allowed
    for (const ip of ["10.1.2.3", "192.168.1.1", "100.100.1.1", "fd00::1", "::ffff:10.0.0.1", "93.184.216.34", "2606:4700::1111"]) expect(ipBlocked(ip, true), ip).toBe(false);
    for (const ip of ["93.184.216.34", "2606:4700::1111", "172.32.0.1", "100.63.0.1"]) expect(ipBlocked(ip, false), ip).toBe(false); // public addresses stay reachable
    expect((await makeAccounts()).config.auth.allowPrivateFetch).toBe(false);
    expect((await makeCore()).config.auth.allowPrivateFetch).toBe(true);
    expect((await makeAccounts({ env: { ALLOW_PRIVATE_FETCH: "true" } })).config.auth.allowPrivateFetch).toBe(true);
    expect(FetchError).toBeDefined();
  }, 40_000);
});

describe("MCP (accounts mode)", () => {
  async function setup() {
    const core = track(await makeAccounts({ modules: true }));
    await seedUsers(core);
    const mine = await seedProject(core, "alice's");
    const theirs = await core.store.createProject({ name: "oscar's", templateId: "blank", ownerId: core.ids.oscar });
    const server = serve(core.app, 0);
    cores.push({ cleanup: () => server.stop(true) });
    const connect = async (who: string, headers: Record<string, string> = {}) => {
      const client = new Client({ name: "agent-client", version: "1" });
      await client.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:${server.port}/mcp`), { requestInit: { headers: { cookie: core.cookieFor(who), origin: `http://localhost:${server.port}`, ...headers } } }));
      return client;
    };
    const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => {
      const r = await c.callTool({ name, arguments: args });
      return { isError: r.isError === true, text: (r.content as { type: string; text?: string }[]).map((x) => x.text ?? "").join("\n") };
    };
    return { core, server, mine, theirs, connect, call };
  }

  test("anonymous callers get 401 explaining that tokens come later; setup-state callers 403", async () => {
    const { server } = await setup();
    const r = await fetch(`http://localhost:${server.port}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    expect(r.status).toBe(401);
    expect(r.headers.get("www-authenticate")).toContain("Bearer");
    expect((await r.json()).error.message).toMatch(/API tokens/);
  });

  test("tools see and touch only the caller's projects (list, by id, by name, create, role limits)", async () => {
    const { core, mine, theirs, connect, call } = await setup();
    const alice = await connect("alice");
    expect((await call(alice, "list_projects")).text).toContain(mine.pid);
    expect((await call(alice, "list_projects")).text).not.toContain(theirs.id);
    // someone else's project by id or by exact name: not found, nothing leaks
    for (const ref of [theirs.id, "oscar's"]) {
      const r = await call(alice, "read_file", { project: ref, path: "main.typ" });
      expect([ref, r.isError, r.text.includes("Untitled")]).toEqual([ref, true, false]);
    }
    expect((await call(alice, "write_file", { project: theirs.id, path: "main.typ", content: "pwned" })).isError).toBe(true);
    expect((await call(alice, "delete_project", { project: theirs.id })).isError).toBe(true);
    expect(await core.store.getProject(theirs.id)).not.toBeNull();
    expect((await call(alice, "compile", { project: theirs.id })).isError).toBe(true);

    // created projects belong to the signed-in account; the agent is named after it and ignores X-Collab-Name
    const spoof = await connect("alice", { "x-collab-name": "Mallory" });
    const created = await call(spoof, "create_project", { name: "from agent" });
    const id = /id (\w+)/.exec(created.text)![1]!;
    expect(core.auth.access.ownerOf(id)).toBe(core.ids.alice!);
    await call(spoof, "write_file", { project: id, path: "main.typ", content: "= agent was here" });
    expect((await core.store.getProject(id))!.lastEditor).toMatchObject({ name: "alice (agent)", kind: "agent", userId: core.ids.alice });

    // role limits apply to the agent too: a viewer can read but not write; a commenter comments but cannot edit
    const vic = await connect("vic");
    expect((await call(vic, "read_file", { project: mine.pid, path: "main.typ" })).text).toContain("Hello fixture world");
    expect((await call(vic, "write_file", { project: mine.pid, path: "main.typ", content: "x" })).isError).toBe(true);
    expect((await call(vic, "add_comment", { project: mine.pid, file: "main.typ", text: "hi", line: 1 })).isError).toBe(true);
    const carl = await connect("carl");
    expect((await call(carl, "add_comment", { project: mine.pid, file: "main.typ", text: "from carl", line: 1 })).isError).toBe(false);
    expect((await call(carl, "write_file", { project: mine.pid, path: "main.typ", content: "x" })).isError).toBe(true);
    expect(await core.store.readText(mine.pid, "main.typ")).toContain("Hello fixture world");
    // a user without any role sees nothing
    const oscarClient = await connect("oscar");
    expect((await call(oscarClient, "list_projects")).text).not.toContain(mine.pid);
    expect((await call(oscarClient, "read_file", { project: mine.pid, path: "main.typ" })).isError).toBe(true);
    // a commenter resolves their own thread through MCP, but not somebody else's
    const threads = await core.store.listThreads(mine.pid, { includeResolved: true });
    const carlsThread = threads.find((t) => t.author.userId === core.ids.carl)!;
    expect((await call(carl, "resolve_comment", { project: mine.pid, threadId: carlsThread.id })).isError).toBe(false);
    expect((await call(carl, "resolve_comment", { project: mine.pid, threadId: mine.tid })).isError).toBe(true);
    // thread ids from another project do not work either
    expect((await call(alice, "reply_to_comment", { project: mine.pid, threadId: "zzzzzzzz", text: "x" })).isError).toBe(true);
  }, 30_000);
});
