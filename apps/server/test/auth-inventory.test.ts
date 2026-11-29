import { afterAll, beforeAll, describe, expect, test , setDefaultTimeout } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inventory, ROUTE_POLICY } from "../src/auth/policy";
import { makeAccounts, type AccountsCore } from "./auth-helpers";

// CPU-starved CI machines: websocket round trips and argon2 can take seconds, not milliseconds
setDefaultTimeout(30_000);

let core: AccountsCore, dist: string;
beforeAll(async () => {
  dist = mkdtempSync(join(tmpdir(), "tc-dist-"));
  writeFileSync(join(dist, "index.html"), "<!doctype html><html><head><script>var themed = 1;</script></head><body>spa</body></html>");
  core = await makeAccounts({ modules: true, env: { WEB_DIST_DIR: dist } });
});
afterAll(() => { core.cleanup(); rmSync(dist, { recursive: true, force: true }); });

/** The only routes that may be reachable without a session. Adding one here is a conscious security decision. */
const PUBLIC_ALLOWLIST = [
  "GET /api/health", "GET /api/auth/config", "POST /api/auth/login", "POST /api/auth/logout", "POST /api/auth/change-password", "GET /*",
  // P2: share link entry, invite landing/registration, open registration (each rate limited per IP; refuse while the instance is in setup state)
  "POST /api/shares/resolve", "POST /api/shares/:token/join", "GET /api/invites/:token", "POST /api/invites/:token/register", "POST /api/auth/register",
];

describe("route inventory", () => {
  test("every registered route and websocket has an explicit access decision (and no stale decisions remain)", () => {
    const registered = inventory(core.app);
    expect(registered.length).toBeGreaterThan(60);
    expect(registered.filter((k) => !(k in ROUTE_POLICY))).toEqual([]); // "registered but no decision": add it to ROUTE_POLICY
    expect(Object.keys(ROUTE_POLICY).filter((k) => !registered.includes(k)).sort()).toEqual([]); // "decision for a route that does not exist"
  });

  test("only the allowlisted routes are public; the websockets and /mcp are marked as such", () => {
    const pub = Object.entries(ROUTE_POLICY).filter(([, p]) => p.kind === "public").map(([k]) => k).sort();
    expect(pub).toEqual([...PUBLIC_ALLOWLIST].sort());
    expect(Object.entries(ROUTE_POLICY).filter(([, p]) => p.kind === "ws").map(([k]) => k).sort()).toEqual(["GET /ws/lsp/:projectId", "GET /ws/yjs/:projectId"]);
    for (const [k, p] of Object.entries(ROUTE_POLICY)) if (p.kind === "project") expect(["project:read", "project:comment", "project:edit", "project:manage", "project:delete", "project:transfer"], k).toContain(p.action);
  });

  test("a route registered without a decision is refused by the guard (fail closed)", async () => {
    const bare = await makeAccounts(); // no SPA catch-all, so the new route is what answers
    try {
      bare.app.get("/api/forgotten/:id", (c) => c.json({ secret: true }));
      expect(inventory(bare.app).filter((k) => !(k in ROUTE_POLICY))).toEqual(["GET /api/forgotten/:id"]);
      const r = await bare.as("admin", "/api/forgotten/1");
      expect(r.status).toBe(500);
      expect((await r.json()).error.code).toBe("route_unguarded");
    } finally { bare.cleanup(); }
  });

  test("unknown API paths and methods answer 404 JSON without data", async () => {
    const r = await core.as(null, "/api/nothing/here");
    expect(r.status).toBe(404);
    expect((await core.as(null, "/api/nothing/here", { method: "POST", json: {} })).status).toBe(404);
  });
});
