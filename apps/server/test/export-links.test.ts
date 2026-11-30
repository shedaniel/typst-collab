import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Database } from "bun:sqlite";
import { ExportLinks } from "../src/auth/export-links";
import { Settings } from "../src/auth/settings";
import { typstBinary } from "../src/compile/testing/config";
import { serve } from "../src/core/app";
import { makeAccounts, seedProject, seedUsers } from "./auth-helpers";

setDefaultTimeout(60_000);
const cleanups: (() => void)[] = [];
afterEach(() => { for (const c of cleanups.splice(0).reverse()) { try { c(); } catch { /* gone */ } } });

const settingsDb = () => { const db = new Database(":memory:"); db.run("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)"); return new Settings(db); };
const q = (s: string) => new URLSearchParams(s);

describe("ExportLinks (signing)", () => {
  test("a link verifies for its own project, purpose, file and options; any change breaks it", () => {
    let now = 1_800_000_000_000;
    const links = new ExportLinks(settingsDb(), () => now);
    const { query, expiresAt } = links.sign("p1", "pdf", "", q("standard=a-2b&pages=1-3&junk=1"));
    expect(expiresAt).toBe(now + 10 * 60 * 1000);
    expect(query).not.toContain("junk"); // only options the export handler reads are carried
    const ok = (params: string, project = "p1", purpose: "pdf" | "png" = "pdf", file = "") => links.verify(project, purpose, file, q(params));
    expect(ok(query)).toEqual({ ok: true, expiresAt });
    expect(ok(query, "p2")).toMatchObject({ ok: false, reason: "invalid" }); // another project
    expect(ok(query, "p1", "png", "1.png")).toMatchObject({ ok: false, reason: "invalid" }); // another purpose
    expect(ok(query.replace("pages=1-3", "pages=1-9"))).toMatchObject({ ok: false, reason: "invalid" }); // altered option
    expect(ok(`${query}&main=other.typ`)).toMatchObject({ ok: false, reason: "invalid" }); // added option
    expect(ok(query.replace("standard=a-2b&", ""))).toMatchObject({ ok: false, reason: "invalid" }); // removed option
    expect(ok(query.replace(/exp=\d+/, `exp=${expiresAt / 1000 + 600}`))).toMatchObject({ ok: false, reason: "invalid" }); // extended expiry
    const sig = /sig=([^&]+)/.exec(query)![1]!;
    expect(ok(query.replace(sig, sig.slice(0, -1) + (sig.endsWith("A") ? "B" : "A")))).toMatchObject({ ok: false, reason: "invalid" });
    expect(ok(query.replace(sig, "short"))).toMatchObject({ ok: false, reason: "malformed" });
    expect(ok("standard=a-2b")).toMatchObject({ ok: false, reason: "missing" });
  });

  test("a png link is bound to its page file; expiry is exactly 10 minutes; the secret persists and can be rotated", () => {
    let now = 1_800_000_000_000;
    const settings = settingsDb();
    const links = new ExportLinks(settings, () => now);
    const { query } = links.sign("p1", "png", "3.png", q("ppi=200"));
    expect(links.verify("p1", "png", "3.png", q(query)).ok).toBe(true);
    expect(links.verify("p1", "png", "4.png", q(query))).toMatchObject({ ok: false, reason: "invalid" });
    now += 10 * 60 * 1000 - 1000;
    expect(links.verify("p1", "png", "3.png", q(query)).ok).toBe(true);
    now += 1000;
    expect(links.verify("p1", "png", "3.png", q(query))).toMatchObject({ ok: false, reason: "expired" });
    now -= 5000;
    expect(new ExportLinks(settings, () => now).verify("p1", "png", "3.png", q(query)).ok).toBe(true); // a restarted server (same settings row) accepts it
    settings.set("export_link_secret", Buffer.alloc(32, 7).toString("base64"));
    expect(links.verify("p1", "png", "3.png", q(query))).toMatchObject({ ok: false, reason: "invalid" }); // rotated: everything outstanding is revoked
    expect(typeof settingsDb().get("export_link_secret")).toBe("undefined");
  });
});

describe.skipIf(!typstBinary())("MCP export_pdf over a signed link (accounts mode)", () => {
  async function setup(now?: () => number) {
    const core = await makeAccounts({ modules: true, now });
    cleanups.push(() => core.cleanup());
    await seedUsers(core);
    const f = await seedProject(core);
    await core.store.writeText(f.pid, "main.typ", "= Signed\nhello\n");
    const server = serve(core.app, 0);
    cleanups.push(() => server.stop(true));
    const tok = await (await core.as("eve", "/api/account/tokens", { json: { label: "agent", scope: "read" } })).json() as { token: string };
    const client = new Client({ name: "t", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:${server.port}/mcp`), { requestInit: { headers: { authorization: `Bearer ${tok.token}` } } }));
    cleanups.push(() => void client.close());
    const call = async (args: Record<string, unknown>) => {
      const r = await client.callTool({ name: "export_pdf", arguments: { project: f.pid, ...args } });
      const content = r.content as { type: string; text?: string; uri?: string; resource?: { blob?: string; mimeType?: string } }[];
      const link = content.find((c) => c.type === "resource_link")?.uri;
      return { content, link, path: link ? link.replace(/^https?:\/\/[^/]+/, "") : "" };
    };
    return { core, f, call };
  }

  test("the tool returns a signed 10-minute link that works without any login, only for that export; the creation is audited", async () => {
    let now = Date.now();
    const { core, f, call } = await setup(() => now);
    const r = await call({ standard: "a-2b", pages: "1" });
    expect(r.link).toMatch(/\/api\/projects\/[^/]+\/export\.pdf\?.*exp=\d+.*sig=/);
    expect(r.content[0]!.text).toContain("expires at");
    // no cookie, no token: a plain GET returns the PDF
    const pdf = await core.app.request(r.path);
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect(new TextDecoder().decode((await pdf.arrayBuffer()).slice(0, 5))).toBe("%PDF-");
    // without the signature the same URL needs a session, as before
    expect((await core.app.request(r.path.split("?")[0]!)).status).toBe(401);
    // altered options, another project, another route: refused
    expect((await core.app.request(r.path.replace("pages=1", "pages=2"))).status).toBe(403);
    expect((await core.app.request(r.path.replace(f.pid, "nope"))).status).toBe(403);
    const other = await (await core.as("alice", "/api/projects", { json: { name: "other" } })).json() as { id: string };
    expect((await core.app.request(r.path.replace(f.pid, other.id))).status).toBe(403); // project-bound
    expect((await core.app.request(`/api/projects/${f.pid}/pages/1.png?${r.path.split("?")[1]}`)).status).toBe(403); // pdf link is not a png link
    expect((await core.app.request(`/api/projects/${f.pid}/export.png.zip?${r.path.split("?")[1]}`)).status).toBe(401); // nor any other route: no session, no access
    expect((await core.app.request(`/api/projects/${f.pid}/versions?${r.path.split("?")[1]}`)).status).toBe(401);
    const bad = await core.app.request(r.path.replace(/sig=[^&]+/, "sig=" + "A".repeat(43)));
    expect([bad.status, ((await bad.json()) as { error: { code: string } }).error.code]).toEqual([403, "invalid_link"]);
    // audited at creation
    const log = core.auth.audit.list({ kind: "export_link" });
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ actorUserId: core.ids.eve, target: f.pid, detail: { purpose: "pdf", via: "token" } });
    // expiry
    now += 10 * 60 * 1000 + 2000;
    const late = await core.app.request(r.path);
    expect([late.status, ((await late.json()) as { error: { code: string } }).error.code]).toEqual([410, "link_expired"]);
  });

  test("embed: true returns the PDF as a base64 resource below 5 MB; bigger files are answered with the link only", async () => {
    const { core, f, call } = await setup();
    const small = await call({ embed: true });
    const res = small.content.find((c) => c.type === "resource")!.resource!;
    expect(res.mimeType).toBe("application/pdf");
    expect(Buffer.from(res.blob!, "base64").subarray(0, 5).toString()).toBe("%PDF-");
    expect(small.link).toBeTruthy();
    await core.store.writeText(f.pid, "main.typ", "#set page(width: 10cm, height: 10cm)\n#for i in range(2600) [#lorem(120) #pagebreak()]\n");
    const big = await call({ embed: true });
    expect(big.content.some((c) => c.type === "resource")).toBe(false);
    expect(big.content.map((c) => c.text ?? "").join("\n")).toMatch(/Not embedded: the PDF is \d+\.\d MB/);
    const dl = await core.app.request(big.path);
    expect(dl.status).toBe(200);
    expect((await dl.arrayBuffer()).byteLength).toBeGreaterThan(5 * 1024 * 1024);
  }, 120_000);
});
