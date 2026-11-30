import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { serve } from "../src/core/app";
import { checkPattern, regexSearch } from "../src/mcp/regex-search";
import { makeAccounts, seedUsers } from "./auth-helpers";
import { makeCore } from "./helpers";

setDefaultTimeout(60_000);
const cleanups: (() => void)[] = [];
afterEach(() => { for (const c of cleanups.splice(0).reverse()) { try { c(); } catch { /* gone */ } } });

const EVIL = "(a+)+$"; // exponential on "aaaa...a!"
// JavaScriptCore gives up after ~0.4 s per line on this input (no hang, but every line costs that); a file of many such lines is minutes of work
const EVIL_TEXT = `${"a".repeat(40)}!\n`.repeat(12);

describe("regexSearch (worker)", () => {
  test("ordinary patterns work: hits, totals, limit, flags", async () => {
    const files: [string, string][] = [["a.typ", "= One\nline two\n= Three\n"], ["b.typ", "= Four\n"]];
    expect(await regexSearch("^= \\w+$", "i", files, 2)).toEqual({ hits: ["a.typ:1: = One", "a.typ:3: = Three"], total: 3 });
    expect((await regexSearch("LINE", "", files, 5)).total).toBe(0);
    expect((await regexSearch("LINE", "i", files, 5)).hits).toEqual(["a.typ:2: line two"]);
  });

  test("a catastrophic pattern is stopped at the deadline with a clear error", async () => {
    const t0 = performance.now();
    await expect(regexSearch(EVIL, "", [["x.typ", EVIL_TEXT]], 10, 400)).rejects.toThrow(/took longer than 0\.4 s and was stopped/);
    expect(performance.now() - t0).toBeLessThan(3000);
  });

  test("pattern length and syntax are checked before anything runs", () => {
    expect(() => checkPattern("a".repeat(201), "")).toThrow(/limited to 200 characters/);
    expect(() => checkPattern("(", "")).toThrow(/Invalid regular expression/);
    expect(() => checkPattern("a".repeat(200), "")).not.toThrow();
  });
});

describe("MCP search", () => {
  async function connect(token: string | null, port: number) {
    const client = new Client({ name: "t", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:${port}/mcp`), { requestInit: { headers: token ? { authorization: `Bearer ${token}` } : {} } }));
    cleanups.push(() => void client.close());
    return client;
  }
  const call = async (c: Client, args: Record<string, unknown>) => {
    const r = await c.callTool({ name: "search", arguments: args });
    return { isError: r.isError === true, text: (r.content as { text?: string }[]).map((x) => x.text ?? "").join("\n") };
  };

  test("a catastrophic regex returns an error within the deadline while /api/health stays responsive", async () => {
    const core = await makeCore({ modules: true });
    cleanups.push(() => core.cleanup());
    const server = serve(core.app, 0);
    cleanups.push(() => server.stop(true));
    const p = await core.store.createProject({ name: "redos" });
    await core.store.writeText(p.id, "evil.typ", EVIL_TEXT);
    const client = await connect(null, server.port);
    let maxHealth = 0, stop = false;
    const probe = (async () => { while (!stop) { const t = performance.now(); await fetch(`http://localhost:${server.port}/api/health`); maxHealth = Math.max(maxHealth, performance.now() - t); await Bun.sleep(25); } })();
    const t0 = performance.now();
    const results = await Promise.all(Array.from({ length: 6 }, () => call(client, { project: p.id, query: EVIL, regex: true })));
    const took = performance.now() - t0;
    stop = true; await probe;
    for (const r of results) expect(r.isError).toBe(true);
    expect(results.some((r) => /took longer than 1\.5 s/.test(r.text))).toBe(true);
    expect(results.every((r) => /took longer|Too many regular-expression/.test(r.text))).toBe(true);
    expect(took).toBeLessThan(15_000); // was: the whole process frozen for 5.6 s per call, one after the other
    expect(maxHealth).toBeLessThan(1500); // the event loop kept running (it was 5648 ms before)
    // plain searches and sane regexes are unaffected
    expect((await call(client, { project: p.id, query: "AAAA" })).text).toContain("evil.typ:1:");
    expect((await call(client, { project: p.id, query: "^a+!$", regex: true })).text).toContain("evil.typ:1:");
    expect((await call(client, { project: p.id, query: "x".repeat(201), regex: true })).text).toMatch(/limited to 200 characters/);
  });

  test("accounts mode: regex searches count against the heavy bucket (RATE_LIMIT_HEAVY_PER_MIN)", async () => {
    const core = await makeAccounts({ modules: true, env: { RATE_LIMIT_HEAVY_PER_MIN: "3" } });
    cleanups.push(() => core.cleanup());
    await seedUsers(core);
    const server = serve(core.app, 0);
    cleanups.push(() => server.stop(true));
    const proj = await (await core.as("alice", "/api/projects", { json: { name: "heavy" } })).json() as { id: string };
    await core.store.writeText(proj.id, "a.typ", "hello\n");
    const tok = await (await core.as("alice", "/api/account/tokens", { json: { label: "bot", scope: "read" } })).json() as { token: string };
    const client = await connect(tok.token, server.port);
    const outcomes: string[] = [];
    for (let i = 0; i < 5; i++) { const r = await call(client, { project: proj.id, query: "hel+o", regex: true }); outcomes.push(r.isError ? r.text.slice(0, 40) : "ok"); }
    expect(outcomes.slice(0, 3)).toEqual(["ok", "ok", "ok"]);
    expect(outcomes[3]).toMatch(/Too many heavy requests/);
    expect((await call(client, { project: proj.id, query: "hello" })).isError).toBe(false); // plain text is not heavy
  });
});
