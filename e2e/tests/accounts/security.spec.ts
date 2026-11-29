import WebSocket from "ws";
import * as Y from "yjs";
import { test, expect, createShare, uniq } from "../../support/fixtures.ts";
import { Api } from "../../support/api.ts";
import { YClient } from "../../support/yclient.ts";

/** The project's text files are a Y.Map<Y.Text> named "files" (packages/shared/src/ydoc.ts). */
const getFiles = (doc: Y.Doc) => doc.getMap<Y.Text>("files");

const DOC = "= Secret\n\nonly for the owner\n";

test.describe("security (accounts mode)", () => {
  test("unauthenticated requests are refused with 401 unauthenticated; only health and config are public", { tag: "@smoke" }, async ({ server }) => {
    const anon = await Api.create(server.url);
    for (const [method, path] of [
      ["GET", "/api/projects"], ["POST", "/api/projects"], ["GET", "/api/projects/whatever/tree"], ["GET", "/api/admin/users"], ["GET", "/api/admin/settings"],
      ["GET", "/api/admin/audit"], ["GET", "/api/account/tokens"], ["GET", "/api/account/usage"], ["GET", "/api/auth/sessions"], ["GET", "/api/templates"], ["GET", "/api/session"],
    ] as const) {
      const r = await anon.call(method, path, method === "POST" ? { json: { name: "x" } } : {});
      expect(r.status, `${method} ${path}`).toBe(401);
      expect(r.body.error.code, `${method} ${path}`).toBe("unauthenticated");
    }
    expect((await anon.get("/api/health")).status).toBe(200);
    const cfg = await anon.get("/api/auth/config");
    expect(cfg.body).toMatchObject({ mode: "accounts", setupRequired: false });
    // the SPA shell itself is public (it renders the login screen)
    expect((await anon.get("/")).status).toBe(200);
    // MCP needs a token
    const mcp = await anon.call("POST", "/mcp", { json: { jsonrpc: "2.0", id: 1, method: "tools/list" }, headers: { accept: "application/json, text/event-stream" } });
    expect(mcp.status).toBe(401);
    await anon.dispose();
  });

  test("cross-project access (IDOR): another user's project is 404 on every route, a viewer cannot manage", { tag: "@smoke" }, async ({ newUser, newProject, server }) => {
    const alice = await newUser();
    const mallory = await newUser();
    const viewer = await newUser();
    const p = await newProject(alice, { name: uniq("idor"), files: { "main.typ": DOC } });
    await alice.api.put(`/api/projects/${p.id}/members`, { username: viewer.username, role: "viewer" });
    const tk = await alice.api.post("/api/account/tokens", { label: "alice-agent", scope: "write" });
    const link = await createShare(alice.api, p.id, { role: "viewer" });
    const asset = await alice.api.call("PUT", `/api/projects/${p.id}/assets/img/secret.png`, { data: Buffer.from("not really a png, but a real asset"), headers: { "content-type": "image/png" } });
    expect(asset.status).toBe(200);
    const aliceSession = (await alice.api.get("/api/auth/sessions")).body.find((x: { current: boolean }) => x.current).id as string;
    const th = await alice.api.post(`/api/projects/${p.id}/threads`, { kind: "comment", file: "main.typ", from: 2, to: 8, text: "secret thread" });
    expect(th.status).toBe(201);
    const ver = await alice.api.post(`/api/projects/${p.id}/versions`, { label: "alice v1" });
    expect(ver.status).toBeLessThan(300);

    const base = `/api/projects/${p.id}`;
    const reads = ["", "/tree", "/files/main.typ", "/versions", "/threads", "/shares", "/members", "/usage", "/access", "/agent-sessions", "/export.zip", "/export.pdf", "/assets/img/secret.png", `/blobs/${asset.body.hash}`];
    for (const suffix of reads) {
      const r = await mallory.api.get(base + suffix);
      expect(r.status, `GET ${suffix}`).toBe(404);
      expect(r.body?.error?.code, `GET ${suffix}`).toBe("not_found");
    }
    const writes: [string, string, unknown?][] = [
      ["PUT", "/files/main.typ", "pwned"], ["PATCH", "", { name: "pwned" }], ["DELETE", ""], ["POST", "/versions", { label: "x" }],
      ["POST", "/shares", { role: "editor", expires: "1d" }], ["PUT", "/members", { username: mallory.username, role: "editor" }], ["POST", "/transfer", { username: mallory.username }],
      ["POST", "/threads", { kind: "comment", file: "main.typ", from: 0, to: 1, text: "x" }], ["POST", "/clone", { name: "stolen" }],
    ];
    for (const [method, suffix, body] of writes) {
      const r = await mallory.api.call(method, base + suffix, typeof body === "string" ? { data: body, headers: { "content-type": "text/plain" } } : { json: body });
      expect(r.status, `${method} ${suffix}`).toBe(404);
    }
    // positive controls: the very same requests work for the owner (so the 404s above are about access, not about wrong ids)
    for (const suffix of ["/assets/img/secret.png", `/blobs/${asset.body.hash}`, "/tree", "/shares"]) expect((await alice.api.get(base + suffix)).status, `alice GET ${suffix}`).toBe(200);
    expect((await alice.api.get("/api/auth/sessions")).body.some((x: { id: string }) => x.id === aliceSession)).toBe(true); // mallory did not revoke it
    expect((await alice.api.get(`${base}/files/main.typ`)).body).toBe(DOC);
    expect((await mallory.api.get("/api/projects")).body.map((x: { id: string }) => x.id)).not.toContain(p.id);

    // ids of other kinds of objects are scoped to their owner as well
    expect((await mallory.api.del(`/api/account/tokens/${tk.body.info.id}`)).status).toBe(404);
    expect((await mallory.api.patch(`${base}/shares/${link.id}`, { revoked: true })).status).toBe(404);
    expect((await mallory.api.post("/api/account/tokens", { label: "x", scope: "read", projectId: p.id })).status).toBe(404);
    expect((await mallory.api.post("/api/shares/resolve", { token: "not-a-real-token-not-a-real-token-xx" })).status).toBe(404);
    expect((await mallory.api.del(`/api/auth/sessions/${aliceSession}`)).status).toBe(404);

    // a viewer reads, but cannot manage or write (403 forbidden, not 404: they know the project exists)
    for (const [method, suffix, body] of [["GET", "/shares"], ["PUT", "/members", { username: viewer.username, role: "editor" }], ["PATCH", "", { name: "x" }], ["DELETE", ""], ["POST", "/versions", { label: "x" }]] as [string, string, unknown?][]) {
      const r = await viewer.api.call(method, base + suffix, body === undefined ? {} : { json: body });
      expect(r.status, `viewer ${method} ${suffix}`).toBe(403);
      expect(r.body.error.code).toBe("forbidden");
    }
    expect((await viewer.api.get(`${base}/files/main.typ`)).status).toBe(200);
    expect((await viewer.api.put(`${base}/files/main.typ`, "x")).status).toBe(403);

    // an anonymous visitor cannot use someone else's id either
    const anon = await Api.create(server.url);
    expect((await anon.get(`${base}/tree`)).status).toBe(401);
    await anon.dispose();
  });

  test("a foreign Origin is refused on mutating requests and websockets; a missing Origin too", async ({ newUser, newProject, server }) => {
    const u = await newUser();
    const p = await newProject(u, { name: uniq("csrf") });
    const evil = await Api.create(server.url, { origin: "http://evil.example" });
    const cookie = await u.api.sessionCookie();
    const withCookie = { cookie: `${cookie.name}=${cookie.value}` };

    const r = await evil.call("POST", "/api/projects", { json: { name: "csrf", templateId: "blank" }, headers: withCookie });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe("bad_origin");
    const login = await evil.call("POST", "/api/auth/login", { json: { username: u.username, password: u.password } });
    expect(login.status).toBe(403);
    expect(login.body.error.code).toBe("bad_origin");
    const del = await evil.call("DELETE", `/api/projects/${p.id}`, { headers: withCookie });
    expect(del.status).toBe(403);

    const noOrigin = await Api.create(server.url, { origin: null });
    const n = await noOrigin.call("POST", "/api/projects", { json: { name: "csrf", templateId: "blank" }, headers: withCookie });
    expect(n.status).toBe(403);
    expect(n.body.error.code).toBe("origin_required");

    // the project survived, nothing was created
    expect((await u.api.get(`/api/projects/${p.id}`)).status).toBe(200);
    expect((await u.api.get("/api/projects")).body).toHaveLength(1);

    // websocket upgrade from another origin: refused before the upgrade
    const refused = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(`${server.url.replace(/^http/, "ws")}/ws/yjs/${p.id}`, { headers: { origin: "http://evil.example", ...withCookie } });
      ws.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
      ws.on("open", () => { ws.close(); reject(new Error("upgrade from a foreign origin succeeded")); });
      ws.on("error", () => resolve(0));
    });
    expect(refused).toBe(403);
    await evil.dispose(); await noOrigin.dispose();
  });

  test("websockets: anonymous and foreign-project connections are closed with 4401 / 4404", async ({ newUser, newProject, server }) => {
    const owner = await newUser();
    const stranger = await newUser();
    const p = await newProject(owner, { name: uniq("ws-auth") });
    const origin = new URL(server.url).origin;
    const closeCode = (headers: Record<string, string>) => new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(`${server.url.replace(/^http/, "ws")}/ws/yjs/${p.id}`, { headers: { origin, ...headers } });
      ws.on("close", (code) => resolve(code));
      ws.on("error", reject);
      setTimeout(() => reject(new Error("socket stayed open")), 15_000);
    });
    expect(await closeCode({})).toBe(4401);
    const c = await stranger.api.sessionCookie();
    expect(await closeCode({ cookie: `${c.name}=${c.value}` })).toBe(4404);
  });

  test("a viewer's websocket write is dropped: the document stays as it was and everyone else sees nothing", { tag: "@smoke" }, async ({ newUser, newProject, server }) => {
    const owner = await newUser();
    const viewer = await newUser();
    const p = await newProject(owner, { name: uniq("ws-viewer"), files: { "main.typ": DOC } });
    await owner.api.put(`/api/projects/${p.id}/members`, { username: viewer.username, role: "viewer" });
    const hdr = async (u: typeof owner) => { const c = await u.api.sessionCookie(); return { origin: new URL(server.url).origin, cookie: `${c.name}=${c.value}` }; };

    const reader = await new YClient(server.url, p.id, await hdr(viewer)).connect();
    const writer = await new YClient(server.url, p.id, await hdr(owner)).connect();
    try {
      await Promise.all([reader.synced, writer.synced]);
      expect(getFiles(reader.doc).get("main.typ")?.toString()).toBe(DOC);
      await expect.poll(() => reader.denied, { message: "told that it is read-only" }).toContain("read-only:viewer");

      // the viewer types into the shared text and adds a new file
      getFiles(reader.doc).get("main.typ")!.insert(0, "// MALICIOUS\n");
      getFiles(reader.doc).set("evil.typ", new Y.Text("pwned"));
      // the server repeats the notice (at most every 5 s) when a write is dropped: keep writing until it does
      reader.denied.length = 0;
      await expect.poll(() => {
        getFiles(reader.doc).get("main.typ")!.insert(0, "x");
        return reader.denied;
      }, { message: "told again after a write", timeout: 20_000, intervals: [500] }).toContain("read-only:viewer");

      expect((await owner.api.get(`/api/projects/${p.id}/files/main.typ`)).body).toBe(DOC);
      expect((await owner.api.get(`/api/projects/${p.id}/files/evil.typ`)).status).toBe(404);
      expect(getFiles(writer.doc).get("main.typ")!.toString()).toBe(DOC);
      expect(getFiles(writer.doc).has("evil.typ")).toBe(false);

      // the owner's edits still reach the viewer
      getFiles(writer.doc).get("main.typ")!.insert(0, "// by owner\n");
      await expect.poll(() => getFiles(reader.doc).get("main.typ")!.toString()).toContain("// by owner");
    } finally { reader.close(); writer.close(); }
  });

  test("secrets are shown once: no plaintext link, invite, session or token comes back from list endpoints", async ({ newUser, newProject, admin }) => {
    const owner = await newUser();
    const p = await newProject(owner, { name: uniq("secrets") });
    const link = await createShare(owner.api, p.id, { role: "viewer" });
    const tok = await owner.api.post("/api/account/tokens", { label: "secret-agent", scope: "read" });
    expect(tok.body.token).toMatch(/^tcp_/);
    const cookie = await owner.api.sessionCookie();

    const bodies = [
      await owner.api.get(`/api/projects/${p.id}/shares`), await owner.api.get("/api/account/tokens"), await owner.api.get("/api/auth/sessions"), await owner.api.get("/api/auth/me"),
      await admin.get(`/api/admin/tokens?user=${owner.username}`), await admin.get(`/api/admin/users/${owner.id}/sessions`), await admin.get("/api/admin/audit?limit=500"),
      await owner.api.get(`/api/projects/${p.id}`), await owner.api.get("/api/projects"),
    ];
    for (const r of bodies) expect(r.status).toBe(200);
    const all = JSON.stringify(bodies.map((b) => b.body));
    expect(all).not.toContain(tok.body.token);
    expect(all).not.toContain(link.token);
    expect(all).not.toContain(cookie.value);
    expect(all).not.toMatch(/tcp_[A-Za-z0-9_-]{20,}/);

    // the session cookie is HttpOnly + SameSite=Lax, never readable from script
    const anon = await Api.create(owner.api.baseURL);
    const login = await anon.post("/api/auth/login", { username: owner.username, password: owner.password });
    const set = login.headers["set-cookie"] ?? "";
    expect(set).toMatch(/tc_session=/);
    expect(set).toMatch(/HttpOnly/i);
    expect(set).toMatch(/SameSite=Lax/i);
    expect(login.body).not.toHaveProperty("token");
    await anon.dispose();
  });

  test("security headers on the app shell and API responses", async ({ server }) => {
    const anon = await Api.create(server.url);
    for (const path of ["/", "/api/auth/config"]) {
      const r = await anon.get(path);
      expect(r.headers["x-content-type-options"], path).toBe("nosniff");
      expect(r.headers["x-frame-options"], path).toBe("DENY");
      expect(r.headers["content-security-policy"], path).toContain("frame-ancestors 'none'");
      expect(r.headers["referrer-policy"], path).toBe("same-origin");
    }
    await anon.dispose();
  });

  test("brute force: ten failed sign-ins lock that username on this address, even for the right password", async ({ newUser, server }) => {
    const u = await newUser();
    const anon = await Api.create(server.url);
    for (let i = 0; i < 10; i++) expect((await anon.post("/api/auth/login", { username: u.username, password: `wrong-password-${i}` })).status).toBe(401);
    const locked = await anon.post("/api/auth/login", { username: u.username, password: u.password });
    expect(locked.status).toBe(429);
    expect(locked.body.error.code).toBe("too_many_attempts");
    expect(locked.body.error.details.retryAfterSec).toBeGreaterThan(0);
    expect(Number(locked.headers["retry-after"])).toBeGreaterThan(0);
    await anon.dispose();
  });
});
