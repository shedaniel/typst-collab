import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { canDo } from "../src/auth/authorize";
import { ROUTE_POLICY, type RoutePolicy } from "../src/auth/policy";
import type { ProjectAction } from "../src/auth/types";
import { typstBinary } from "../src/compile/testing/config";
import { makeAccounts, seedProject, seedUsers, type AccountsCore, type Fixture, type Who } from "./auth-helpers";

/**
 * Table-driven authorization matrix. The rows come from ROUTE_POLICY (the route inventory), so a new route cannot be added without a
 * request template here AND a decision there. Columns: anonymous, a user without access, viewer, commenter, editor, owner, admin,
 * a disabled user, and the setup state.
 */

interface Req {
  path: (f: Fixture, o: Fixture, core: AccountsCore) => string;
  json?: (f: Fixture, o: Fixture) => unknown;
  body?: () => BodyInit;
  headers?: Record<string, string>;
  /** Statuses that mean "allowed and the handler ran". */
  ok: number[];
  /** Override for a principal (e.g. an in-handler rule). */
  expect?: (who: Who) => number[] | undefined;
}

const P = (f: Fixture) => `/api/projects/${f.pid}`;
const typst = typstBinary() !== null;
const compileOk = typst ? [200] : [200, 422, 500, 501, 502];
const png = () => new Uint8Array([137, 80, 78, 71, 9, 9, 9]);

let n = 0;
const R: Record<string, Req> = {
  // public
  "GET /api/health": { path: () => "/api/health", ok: [200] },
  "GET /api/auth/config": { path: () => "/api/auth/config", ok: [200] },
  "POST /api/auth/login": { path: () => "/api/auth/login", json: () => ({ username: `ghost${n++}`, password: "nope-nope-nope" }), ok: [401], headers: { "x-forwarded-for": "198.51.100.7" } },
  "POST /api/auth/logout": { path: () => "/api/auth/logout", ok: [200] },
  "POST /api/auth/change-password": { path: () => "/api/auth/change-password", json: () => ({ currentPassword: "wrong-current", newPassword: "some-new-password" }), ok: [403], expect: (w) => (w === "anonymous" ? [401] : w === "dan" ? [401] : undefined) },
  "GET /*": { path: () => "/", ok: [200] },
  // account
  "GET /api/auth/me": { path: () => "/api/auth/me", ok: [200] },
  "GET /api/auth/sessions": { path: () => "/api/auth/sessions", ok: [200] },
  "DELETE /api/auth/sessions/:id": { path: () => "/api/auth/sessions/0000000000000000", ok: [404] },
  "POST /api/auth/logout-all": { path: () => "/api/auth/logout-all", ok: [200] },
  "GET /api/session": { path: () => "/api/session", ok: [200] },
  "GET /api/config": { path: () => "/api/config", ok: [200] },
  // admin
  "GET /api/admin/users": { path: () => "/api/admin/users", ok: [200] },
  "POST /api/admin/users": { path: () => "/api/admin/users", json: () => ({ username: `made${n++}x` }), ok: [201] },
  "PATCH /api/admin/users/:id": { path: (f) => `/api/admin/users/${f.uid}`, json: () => ({ displayName: "Renamed" }), ok: [200] },
  "POST /api/admin/users/:id/reset-password": { path: (f) => `/api/admin/users/${f.uid}/reset-password`, ok: [200] },
  "DELETE /api/admin/users/:id": { path: (f) => `/api/admin/users/${f.uid}`, ok: [200] },
  // projects
  "GET /api/projects": { path: () => "/api/projects", ok: [200] },
  "GET /api/templates": { path: () => "/api/templates", ok: [200] },
  "POST /api/projects": { path: () => "/api/projects", json: () => ({ name: "created" }), ok: [201] },
  "POST /api/projects/import": { path: () => "/api/projects/import?name=zip", body: () => zipSync({ "main.typ": strToU8("= zip") }) as unknown as BodyInit, headers: { "content-type": "application/zip" }, ok: [201] },
  "GET /api/projects/:id": { path: P, ok: [200] },
  "PATCH /api/projects/:id": { path: P, json: () => ({ name: "renamed" }), ok: [200] },
  "DELETE /api/projects/:id": { path: P, ok: [200] },
  "GET /api/projects/:id/access": { path: (f) => `${P(f)}/access`, ok: [200] },
  "POST /api/projects/:id/transfer": { path: (f) => `${P(f)}/transfer`, json: () => ({ username: "oscar" }), ok: [200] },
  "GET /api/projects/:id/members": { path: (f) => `${P(f)}/members`, ok: [200] },
  "PUT /api/projects/:id/members": { path: (f) => `${P(f)}/members`, json: () => ({ username: "oscar", role: "viewer" }), ok: [200] },
  "DELETE /api/projects/:id/members/:userId": { path: (f, _o, c) => `${P(f)}/members/${c.ids.vic}`, ok: [200] },
  // files
  "GET /api/projects/:id/tree": { path: (f) => `${P(f)}/tree`, ok: [200] },
  "GET /api/projects/:id/files/*": { path: (f) => `${P(f)}/files/main.typ`, ok: [200] },
  "PUT /api/projects/:id/files/*": { path: (f) => `${P(f)}/files/new.typ`, body: () => "= hacked", headers: { "content-type": "text/plain" }, ok: [200] },
  "DELETE /api/projects/:id/files/*": { path: (f) => `${P(f)}/files/main.typ`, ok: [200] },
  "POST /api/projects/:id/move": { path: (f) => `${P(f)}/move`, json: () => ({ from: "main.typ", to: "moved.typ" }), ok: [200] },
  "POST /api/projects/:id/dirs": { path: (f) => `${P(f)}/dirs`, json: () => ({ path: "newdir" }), ok: [201] },
  "PUT /api/projects/:id/assets/*": { path: (f) => `${P(f)}/assets/new.png`, body: png, headers: { "content-type": "image/png" }, ok: [200] },
  "GET /api/projects/:id/assets/*": { path: (f) => `${P(f)}/assets/${f.assetPath}`, ok: [200] },
  "GET /api/projects/:id/blobs/:hash": { path: (f) => `${P(f)}/blobs/${f.hash}`, ok: [200] },
  "GET /api/projects/:id/versions": { path: (f) => `${P(f)}/versions`, ok: [200] },
  "POST /api/projects/:id/versions": { path: (f) => `${P(f)}/versions`, json: () => ({ label: "x" }), ok: [201] },
  "GET /api/projects/:id/versions/:vid": { path: (f) => `${P(f)}/versions/${f.vid}`, ok: [200] },
  "POST /api/projects/:id/versions/:vid/restore": { path: (f) => `${P(f)}/versions/${f.vid}/restore`, ok: [200] },
  "GET /api/projects/:id/export.zip": { path: (f) => `${P(f)}/export.zip`, ok: [200] },
  // threads
  "GET /api/projects/:id/threads": { path: (f) => `${P(f)}/threads`, ok: [200] },
  "POST /api/projects/:id/threads": { path: (f) => `${P(f)}/threads`, json: () => ({ kind: "comment", file: "main.typ", from: 0, to: 3, text: "hi" }), ok: [201] },
  "POST /api/projects/:id/threads/:threadId/replies": { path: (f) => `${P(f)}/threads/${f.tid}/replies`, json: () => ({ text: "re" }), ok: [200] },
  "POST /api/projects/:id/threads/:threadId/resolve": { path: (f) => `${P(f)}/threads/${f.tid}/resolve`, json: () => ({ resolved: true }), ok: [200], expect: (w) => (w === "carl" ? [403] : undefined) }, // commenters: own threads only
  "POST /api/projects/:id/threads/:threadId/accept": { path: (f) => `${P(f)}/threads/${f.tid}/accept`, ok: [400] }, // a plain comment is not an open suggestion
  "POST /api/projects/:id/threads/:threadId/reject": { path: (f) => `${P(f)}/threads/${f.tid}/reject`, ok: [400] },
  // activity
  "GET /api/projects/:id/activity": { path: (f) => `${P(f)}/activity`, ok: [200] },
  "GET /api/projects/:id/activity/stream": { path: (f) => `${P(f)}/activity/stream`, ok: [200] },
  "GET /api/projects/:id/agent-sessions": { path: (f) => `${P(f)}/agent-sessions`, ok: [200] },
  "GET /api/projects/:id/agent-sessions/:sessionId/changes": { path: (f) => `${P(f)}/agent-sessions/${f.sid}/changes`, ok: [200] },
  // compile
  "POST /api/projects/:id/compile": { path: (f) => `${P(f)}/compile`, json: () => ({ format: "pdf" }), ok: compileOk },
  "GET /api/projects/:id/export.pdf": { path: (f) => `${P(f)}/export.pdf`, ok: compileOk },
  "GET /api/projects/:id/export-options": { path: (f) => `${P(f)}/export-options`, ok: compileOk },
  "GET /api/projects/:id/export.png.zip": { path: (f) => `${P(f)}/export.png.zip`, ok: compileOk },
  "GET /api/projects/:id/export.svg.zip": { path: (f) => `${P(f)}/export.svg.zip`, ok: compileOk },
  "GET /api/projects/:id/check": { path: (f) => `${P(f)}/check`, ok: compileOk },
  "GET /api/projects/:id/pages/:file": { path: (f) => `${P(f)}/pages/1.png`, ok: compileOk },
  // shared resources
  "GET /api/cite/lookup": { path: (f) => `/api/cite/lookup?q=not-an-identifier&project=${f.pid}`, ok: [400], expect: (w) => (w === "oscar" ? [404] : undefined) }, // ?project= is checked in the handler
  "GET /api/packages/index.json": { path: () => "/api/packages/index.json", ok: [200] },
  "GET /api/packages/preview/:file": { path: () => "/api/packages/preview/demo-1.0.0.tar.gz", ok: [200] },
  "GET /api/fonts/default": { path: () => "/api/fonts/default", ok: [200] },
  "GET /api/fonts/files/:file": { path: () => "/api/fonts/files/missing.ttf", ok: [404] },
  // mcp
  "POST /mcp": { path: () => "/mcp", json: () => ({ jsonrpc: "2.0", id: 1, method: "tools/list" }), headers: { accept: "application/json, text/event-stream" }, ok: [200] },
  "GET /mcp": { path: () => "/mcp", ok: [405] },
  "DELETE /mcp": { path: () => "/mcp", ok: [405] },
};

const WHO: Who[] = ["anonymous", "oscar", "vic", "carl", "eve", "alice", "admin", "dan"];
const ROLE: Partial<Record<Who, "viewer" | "commenter" | "editor" | "owner">> = { vic: "viewer", carl: "commenter", eve: "editor", alice: "owner", admin: "owner", dan: "editor" };

/** What the policy says should happen for `who` (the guard's contract): the accepted statuses and whether the handler should run. */
function expected(policy: RoutePolicy, req: Req, who: Who): { want: number[]; runs: boolean } {
  const override = req.expect?.(who);
  const ran = { want: override ?? req.ok, runs: true };
  if (policy.kind === "public") return ran;
  if (who === "anonymous" || who === "dan") return { want: [401], runs: false }; // dan is disabled
  if (policy.kind === "authenticated" || policy.kind === "mcp") return ran;
  if (policy.kind === "admin") return who === "admin" ? ran : { want: [403], runs: false };
  if (policy.kind === "project") {
    const role = ROLE[who];
    if (!role) return { want: [404], runs: false }; // oscar: no access, existence not revealed
    return canDo(role, policy.action as ProjectAction) ? ran : { want: [403], runs: false };
  }
  throw new Error(`unexpected policy ${policy.kind}`);
}

let core: AccountsCore, setup: AccountsCore, dist: string;
let f: Fixture, o: Fixture;

beforeAll(async () => {
  dist = mkdtempSync(join(tmpdir(), "tc-matrix-"));
  writeFileSync(join(dist, "index.html"), "<!doctype html><title>spa</title>");
  const mk = async (setupState: boolean) => {
    const c = await makeAccounts({ modules: true, setup: setupState, env: { WEB_DIST_DIR: dist } });
    await seedUsers(c);
    mkdirSync(join(c.config.packageCacheDir, "preview"), { recursive: true });
    writeFileSync(join(c.config.packageCacheDir, "preview", "index.json"), "[]");
    writeFileSync(join(c.config.packageCacheDir, "preview", "demo-1.0.0.tar.gz"), "x");
    return c;
  };
  core = await mk(false);
  setup = await mk(true);
  const stranger = await seedProject(core, "stranger's"); // somebody else's project, for IDOR checks
  o = stranger;
  f = await seedProject(core);
  core.auth.users.setDisabled(core.ids.dan!, true);
});
afterAll(() => { core.cleanup(); setup.cleanup(); rmSync(dist, { recursive: true, force: true }); });

async function send(c: AccountsCore, who: Who | "default-admin", key: string, fx: Fixture) {
  const req = R[key]!;
  const [method] = key.split(" ") as [string];
  const headers: Record<string, string> = { ...req.headers };
  const init: RequestInit & { json?: unknown } = { method, headers };
  if (req.json) init.json = req.json(fx, o);
  if (req.body) init.body = req.body();
  const res = await c.as(who === "default-admin" ? "admin" : who, req.path(fx, o, c), init);
  if (res.headers.get("content-type")?.includes("event-stream")) { await res.body?.cancel(); return { res, text: "" }; }
  return { res, text: await res.text() };
}

const snapshot = async (c: AccountsCore, fx: Fixture) => {
  const all = await c.store.readAll(fx.pid);
  const sorted = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
  return JSON.stringify({
    project: await c.store.getProject(fx.pid), owner: c.auth.access.ownerOf(fx.pid), members: c.auth.access.members(fx.pid),
    files: sorted(all.files), assets: Object.keys(all.assets), versions: (await c.store.listVersions(fx.pid)).length,
    threads: (await c.store.listThreads(fx.pid, { includeResolved: true })).map((t) => [t.id, t.messages.length, t.resolved]),
    user: c.auth.users.byId(fx.uid),
  }, (k, v) => (k === "updatedAt" || k === "lastEditor" ? undefined : v));
};

describe("matrix: every route x every principal (accounts mode)", () => {
  test("every inventory route has a request template", () => {
    const missing = Object.entries(ROUTE_POLICY).filter(([k, p]) => p.kind !== "ws" && !(k in R)).map(([k]) => k);
    expect(missing).toEqual([]);
    expect(Object.keys(R).filter((k) => !(k in ROUTE_POLICY))).toEqual([]);
  });

  for (const [key, policy] of Object.entries(ROUTE_POLICY)) {
    if (policy.kind === "ws") continue;
    test(key, async () => {
      const req = R[key]!;
      const denied = await seedProject(core, "deny-fixture");
      const before = await snapshot(core, denied);
      const failures: string[] = [];
      for (const who of WHO) {
        const { want, runs } = expected(policy, req, who);
        const fx = runs ? await seedProject(core, `allow-${who}`) : denied; // handlers that run may change state: fresh project each
        const { res, text } = await send(core, who, key, fx);
        if (!want.includes(res.status)) failures.push(`${who}: got ${res.status}, want ${want.join("|")} :: ${text.slice(0, 160)}`);
        if (!runs) {
          const code = (JSON.parse(text || "null") as { error?: { code?: string } } | null)?.error?.code;
          if (!["unauthenticated", "forbidden", "not_found"].includes(code)) failures.push(`${who}: denial without a policy error code (${code})`);
          // the denial must not leak the resource
          if (/Fixture|deny-fixture|main\.typ|Hello fixture/.test(text)) failures.push(`${who}: denial body leaks project data`);
        }
      }
      expect(failures).toEqual([]);
      expect(await snapshot(core, denied)).toBe(before); // denied calls change nothing
    }, 60_000);
  }
});

describe("matrix: setup state", () => {
  test("everything but the public routes (and /me for the signed-in admin) is 403 setup_required", async () => {
    await seedProject(setup, "setup-fixture");
    const sf = await seedProject(setup, "setup-fixture-2");
    const failures: string[] = [];
    for (const [key, policy] of Object.entries(ROUTE_POLICY)) {
      if (policy.kind === "ws") continue;
      for (const who of ["anonymous", "default-admin"] as const) {
        const { res, text } = await send(setup, who, key, sf);
        const code = res.status >= 400 ? (JSON.parse(text || "null") as { error?: { code?: string } } | null)?.error?.code : undefined;
        const open = policy.kind === "public" || key === "GET /api/auth/me"; // /me: the signed-in admin gets 200, anonymous 401 (not 403)
        if (open ? res.status === 403 && code === "setup_required" : !(res.status === 403 && code === "setup_required")) failures.push(`${who} ${key}: ${res.status} ${code}`);
      }
    }
    expect(failures).toEqual([]);
  }, 60_000);
});

describe("IDOR", () => {
  test("another project's blob hash, thread, version, agent session and asset are 404 under my own project id", async () => {
    const own = await seedProject(core, "idor-own");
    const foreign = await seedProject(core, "idor-foreign");
    const base = `/api/projects/${own.pid}`;
    const get = async (path: string, who = "alice") => (await core.as(who, path)).status;
    expect(await get(`${base}/blobs/${foreign.hash}`)).toBe(404);
    expect(await get(`${base}/blobs/${own.hash}`)).toBe(200);
    expect(await get(`${base}/versions/${foreign.vid}`)).toBe(404);
    expect(await get(`${base}/agent-sessions/${foreign.sid}/changes`)).toBe(404);
    const reply = (tid: string) => core.as("alice", `${base}/threads/${tid}/replies`, { json: { text: "x" } });
    expect((await reply(foreign.tid)).status).toBe(404);
    expect((await core.as("alice", `${base}/threads/${foreign.tid}/resolve`, { json: { resolved: true } })).status).toBe(404);
    expect((await core.as("alice", `${base}/versions/${foreign.vid}/restore`, { method: "POST" })).status).toBe(404);
    // unrelated user: listing never contains foreign projects, direct access is 404 (not 403)
    const ids = (await (await core.as("oscar", "/api/projects")).json()).map((p: { id: string }) => p.id);
    expect(ids).not.toContain(own.pid);
    expect(await get(`/api/projects/${own.pid}`, "oscar")).toBe(404);
    expect(await get(`/api/projects/${own.pid}/blobs/${own.hash}`, "oscar")).toBe(404);
    // a malformed id cannot reach another project either
    expect(await get(`/api/projects/..%2F${own.pid}/tree`)).not.toBe(200);
  });

  test("commenters create, reply to and resolve THEIR OWN threads (REST), not other people's", async () => {
    const fx = await seedProject(core, "own-thread");
    const base = `/api/projects/${fx.pid}/threads`;
    const created = await core.as("carl", base, { json: { kind: "comment", file: "main.typ", from: 0, to: 3, text: "mine" } });
    expect(created.status).toBe(201);
    const mine = await created.json();
    expect(mine.author.userId).toBe(core.ids.carl!); // stamped from the account
    expect((await core.as("carl", `${base}/${mine.id}/replies`, { json: { text: "more" } })).status).toBe(200);
    const resolved = await core.as("carl", `${base}/${mine.id}/resolve`, { json: { resolved: true } });
    expect([resolved.status, (await resolved.json()).resolved]).toEqual([200, true]);
    expect((await core.as("carl", `${base}/${mine.id}/resolve`, { json: { resolved: false } })).status).toBe(200); // reopen own
    expect((await core.as("carl", `${base}/${fx.tid}/resolve`, { json: { resolved: true } })).status).toBe(403); // alice's thread
    expect((await core.as("vic", base, { json: { kind: "comment", file: "main.typ", from: 0, to: 3, text: "no" } })).status).toBe(403);
    expect((await core.as("eve", `${base}/${mine.id}/resolve`, { json: { resolved: true } })).status).toBe(200); // editors: any thread
  });

  test("project list: members see shared projects with their role; admin sees all and is flagged", async () => {
    const shared = await seedProject(core, "list-fixture");
    const asVic = (await (await core.as("vic", "/api/projects")).json()) as { id: string; role: string; ownerName: string; viaAdmin?: boolean }[];
    expect(asVic.find((p) => p.id === shared.pid)).toMatchObject({ role: "viewer", ownerName: "alice" });
    const asAdmin = (await (await core.as("admin", "/api/projects")).json()) as typeof asVic;
    expect(asAdmin.find((p) => p.id === shared.pid)).toMatchObject({ role: "owner", viaAdmin: true });
    const asAlice = (await (await core.as("alice", "/api/projects")).json()) as typeof asVic;
    expect(asAlice.find((p) => p.id === shared.pid)?.viaAdmin).toBeUndefined();
    const access = async (who: string) => (await (await core.as(who, `/api/projects/${shared.pid}/access`)).json());
    expect(await access("vic")).toEqual({ role: "viewer", canEdit: false, canComment: false, canManage: false });
    expect(await access("carl")).toEqual({ role: "commenter", canEdit: false, canComment: true, canManage: false });
    expect(await access("eve")).toEqual({ role: "editor", canEdit: true, canComment: true, canManage: false });
    expect(await access("alice")).toEqual({ role: "owner", canEdit: true, canComment: true, canManage: true });
    expect(await access("admin")).toEqual({ role: "owner", canEdit: true, canComment: true, canManage: true, viaAdmin: true });
  });

  test("created projects belong to the creator; transfer moves ownership; members CRUD", async () => {
    const created = await (await core.as("carl", "/api/projects", { json: { name: "carl's" } })).json();
    expect(created).toMatchObject({ ownerId: core.ids.carl, ownerName: "carl", role: "owner" });
    expect((await core.as("vic", `/api/projects/${created.id}`)).status).toBe(404);
    const put = await core.as("carl", `/api/projects/${created.id}/members`, { method: "PUT", json: { username: "VIC", role: "commenter" } });
    expect((await put.json()).members).toMatchObject([{ username: "vic", role: "commenter" }]);
    expect((await core.as("vic", `/api/projects/${created.id}`)).status).toBe(200);
    expect((await core.as("vic", `/api/projects/${created.id}/members`)).status).toBe(403); // members list is for managers
    expect((await core.as("carl", `/api/projects/${created.id}/members`, { method: "PUT", json: { username: "carl", role: "viewer" } })).status).toBe(400);
    expect((await core.as("carl", `/api/projects/${created.id}/members`, { method: "PUT", json: { username: "ghost", role: "viewer" } })).status).toBe(404);
    expect((await core.as("carl", `/api/projects/${created.id}/members/${core.ids.vic}`, { method: "DELETE" })).status).toBe(200);
    expect((await core.as("vic", `/api/projects/${created.id}`)).status).toBe(404);
    const tr = await core.as("carl", `/api/projects/${created.id}/transfer`, { json: { username: "eve", keepAsEditor: true } });
    expect(tr.status).toBe(200);
    expect(core.auth.access.ownerOf(created.id)).toBe(core.ids.eve!);
    expect(core.auth.access.memberRole(created.id, core.ids.carl!)).toBe("editor");
    expect((await core.as("carl", `/api/projects/${created.id}`, { method: "DELETE" })).status).toBe(403);
    const kinds = core.auth.audit.list({ limit: 200 }).map((e) => e.kind);
    expect(kinds).toEqual(expect.arrayContaining(["member_set", "member_remove", "project_transfer"]));
  });
});
