import { afterAll, beforeAll, describe, expect, test, setDefaultTimeout } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadAiDetectConfig } from "../src/aidetect/config";
import { makeAccounts, makeGuest, seedProject, seedUsers, type AccountsCore, type Fixture } from "./auth-helpers";
import { makeCore } from "./helpers";

setDefaultTimeout(30_000);

const MIXED = JSON.parse(readFileSync(join(import.meta.dir, "../src/aidetect/fixtures/zerogpt-mixed.json"), "utf8"));
const WORDS = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(" ");
const TEXT = `${WORDS(60)}.`; // a distinctive text that must never show up in logs or the audit trail

type Handler = (url: string, init: RequestInit) => Promise<Response>;
let handler: Handler = async () => new Response(JSON.stringify(MIXED));
const calls: { url: string; init: RequestInit }[] = [];
const fakeFetch: Handler = async (url, init) => { calls.push({ url, init }); return handler(url, init); };
const post = (core: AccountsCore, who: string | null, f: Fixture, json: unknown, init: RequestInit = {}) => core.as(who, `/api/projects/${f.pid}/ai-check`, { json, ...init });

describe("AI check (accounts mode, keyless default)", () => {
  let core: AccountsCore, f: Fixture;
  beforeAll(async () => {
    core = await makeAccounts({ aiDetect: { fetch: fakeFetch }, env: { AI_DETECT_PER_MIN: "1000", AI_DETECT_PER_HOUR: "1000" } });
    await seedUsers(core);
    f = await seedProject(core);
  });
  afterAll(() => core.cleanup());

  test("role gating: only editors and above (server side, nothing reaches the detector otherwise)", async () => {
    calls.length = 0;
    const g = (role: "viewer" | "commenter" | "editor") => makeGuest(core, f.pid, role).cookie;
    for (const [who, init] of [["vic", {}], ["carl", {}], [null, {}], ["oscar", {}], ["dan-no", {}], ["x", { headers: { cookie: g("viewer") } }], ["y", { headers: { cookie: g("commenter") } }]] as const) {
      const r = await post(core, who === "x" || who === "y" ? null : who === "dan-no" ? "oscar" : who, f, { text: TEXT }, init);
      const expected = who === null ? 401 : who === "oscar" || who === "dan-no" ? 404 : 403;
      expect(r.status, String(who)).toBe(expected);
    }
    // an API token authenticates /mcp only; sent here it is ignored, i.e. anonymous
    expect((await post(core, null, f, { text: TEXT }, { headers: { authorization: `Bearer tcp_${"A".repeat(43)}` } })).status).toBe(401);
    expect(calls).toHaveLength(0);
    for (const who of ["eve", "mona", "alice", "admin"]) {
      const r = await post(core, who, f, { text: TEXT });
      expect(r.status, who).toBe(200);
    }
    expect((await post(core, null, f, { text: TEXT }, { headers: { cookie: g("editor") } })).status).toBe(200);
  });

  test("CSRF: a cross-origin POST is refused", async () => {
    expect((await post(core, "eve", f, { text: TEXT }, { headers: { origin: "https://evil.example" } })).status).toBe(403);
  });

  test("normalised result; keyless request goes to the fixed host with browser-like headers", async () => {
    calls.length = 0;
    const r = await post(core, "eve", f, { provider: "zerogpt", text: TEXT });
    const j = await r.json() as Record<string, unknown>;
    expect(j).toMatchObject({ provider: "zerogpt", aiPercent: 100, verdict: "ai", words: 185, checkedChars: TEXT.length });
    expect(Array.isArray(j.flaggedSentences)).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://api.zerogpt.com/api/detect/detectText");
    expect((calls[0]!.init.headers as Record<string, string>).origin).toBe("https://www.zerogpt.com");
    expect(JSON.parse(calls[0]!.init.body as string).input_text).toBe(TEXT);
  });

  test("unknown provider, bad body, too long (never truncated), too short; none of them reach the detector", async () => {
    calls.length = 0;
    expect((await post(core, "eve", f, { provider: "nope", text: TEXT })).status).toBe(400);
    expect((await post(core, "eve", f, { text: 5 })).status).toBe(400);
    expect((await core.as("eve", `/api/projects/${f.pid}/ai-check`, { method: "POST", body: "not json", headers: { "content-type": "application/json" } })).status).toBe(400);
    const long = await post(core, "eve", f, { text: `${WORDS(2000)}`.slice(0, 15_001) });
    expect(long.status).toBe(413);
    expect(((await long.json()) as { error: { code: string; message: string } }).error).toMatchObject({ code: "text_too_long" });
    expect((await post(core, "eve", f, { text: `${WORDS(2000)}`.slice(0, 15_000) })).status).toBe(200); // exactly the limit is fine
    const short = await post(core, "eve", f, { text: "just a few words" });
    expect(short.status).toBe(422);
    expect(((await short.json()) as { error: { code: string } }).error.code).toBe("too_short");
    const huge = await post(core, "eve", f, { text: "a ".repeat(40_000) });
    expect(huge.status).toBe(413); // body cap (64 KB)
    expect(calls).toHaveLength(1);
  });

  test("upstream failures are mapped and never leak upstream bodies", async () => {
    const run = async (h: Handler) => { handler = h; const r = await post(core, "eve", f, { text: TEXT }); return { status: r.status, retry: r.headers.get("retry-after"), body: await r.text() }; };
    const secret = "UPSTREAM-SECRET-BODY";
    expect(await run(async () => new Response(secret, { status: 429 }))).toMatchObject({ status: 429, retry: "60" });
    for (const status of [500, 503]) { const r = await run(async () => new Response(secret, { status })); expect(r.status).toBe(502); expect(r.body).not.toContain(secret); }
    const unreachable = await run(async () => { throw new TypeError("connect ECONNREFUSED 1.2.3.4"); });
    expect(unreachable.status).toBe(502);
    expect(unreachable.body).not.toContain("1.2.3.4");
    const timeout = await run(async () => { throw Object.assign(new Error("timed out"), { name: "TimeoutError" }); });
    expect(timeout.status).toBe(502);
    expect(JSON.parse(timeout.body).error.code).toBe("detector_timeout");
    expect((await run(async () => new Response(secret, { status: 200 }))).status).toBe(502); // not JSON
    expect((await run(async () => new Response(JSON.stringify({ success: true, data: {} })))).status).toBe(502); // no score
    expect((await run(async () => new Response(secret, { status: 403 }))).status).toBe(502);
    expect((await run(async () => new Response(JSON.stringify({ success: false, code: 400, message: secret })))).status).toBe(422);
    handler = async () => new Response(JSON.stringify(MIXED));
  });

  test("the audit trail records the check but never the text", async () => {
    await post(core, "eve", f, { text: TEXT });
    const entries = core.auth.audit.list({ kind: "ai_check", limit: 5 });
    expect(entries.length).toBeGreaterThan(0);
    expect(entries[0]).toMatchObject({ kind: "ai_check", target: f.pid, detail: { provider: "zerogpt", chars: TEXT.length } });
    expect(JSON.stringify(entries)).not.toContain("word10");
  });

  test("availability is part of GET /api/config", async () => {
    const j = await (await core.as("eve", "/api/config")).json() as { aiDetect: Record<string, unknown> };
    expect(j.aiDetect).toEqual({ enabled: true, provider: "zerogpt", label: "ZeroGPT", maxChars: 15_000, minWords: 40, official: false });
  });
});

describe("AI check limits", () => {
  test("per-user rate limit (per minute) answers 429 with Retry-After; other users are unaffected", async () => {
    const core = await makeAccounts({ aiDetect: { fetch: fakeFetch }, env: { AI_DETECT_PER_MIN: "2", AI_DETECT_PER_HOUR: "1000" } });
    try {
      await seedUsers(core);
      const f = await seedProject(core);
      expect((await post(core, "eve", f, { text: TEXT })).status).toBe(200);
      expect((await post(core, "eve", f, { text: TEXT })).status).toBe(200);
      const r = await post(core, "eve", f, { text: TEXT });
      expect(r.status).toBe(429);
      expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
      expect((await post(core, "mona", f, { text: TEXT })).status).toBe(200);
      expect((await post(core, "eve", f, { text: "short" })).status).toBe(422); // validation comes before the budget
    } finally { core.cleanup(); }
  });

  test("hourly limit", async () => {
    const core = await makeAccounts({ aiDetect: { fetch: fakeFetch }, env: { AI_DETECT_PER_MIN: "0", AI_DETECT_PER_HOUR: "2" } });
    try {
      await seedUsers(core);
      const f = await seedProject(core);
      for (let i = 0; i < 2; i++) expect((await post(core, "eve", f, { text: TEXT })).status).toBe(200);
      expect((await post(core, "eve", f, { text: TEXT })).status).toBe(429);
    } finally { core.cleanup(); }
  });

  test("global concurrency cap answers 503 busy", async () => {
    const core = await makeAccounts({ aiDetect: { fetch: fakeFetch }, env: { AI_DETECT_PER_MIN: "0", AI_DETECT_PER_HOUR: "0", AI_DETECT_MAX_CONCURRENT: "1" } });
    try {
      await seedUsers(core);
      const f = await seedProject(core);
      let release!: () => void;
      handler = () => new Promise<Response>((resolve) => { release = () => resolve(new Response(JSON.stringify(MIXED))); });
      const first = post(core, "eve", f, { text: TEXT });
      while (!release) await new Promise((r) => setTimeout(r, 5));
      const second = await post(core, "mona", f, { text: TEXT });
      expect(second.status).toBe(503);
      expect(second.headers.get("retry-after")).toBe("5");
      release();
      expect((await first).status).toBe(200);
      handler = async () => new Response(JSON.stringify(MIXED));
      expect((await post(core, "mona", f, { text: TEXT })).status).toBe(200); // the slot is free again
    } finally { core.cleanup(); }
  });
});

describe("AI check configuration", () => {
  test("AI_DETECT=off: 404 with a clear message for editors (viewers still get 403), config says disabled", async () => {
    const core = await makeAccounts({ aiDetect: { fetch: fakeFetch }, env: { AI_DETECT: "off" } });
    try {
      await seedUsers(core);
      const f = await seedProject(core);
      calls.length = 0;
      const r = await post(core, "eve", f, { text: TEXT });
      expect(r.status).toBe(404);
      expect(((await r.json()) as { error: { code: string; message: string } }).error).toMatchObject({ code: "ai_detect_disabled", message: expect.stringContaining("not enabled") });
      expect((await post(core, "vic", f, { text: TEXT })).status).toBe(403);
      expect(((await (await core.as("eve", "/api/config")).json()) as { aiDetect: { enabled: boolean } }).aiDetect.enabled).toBe(false);
      expect(calls).toHaveLength(0);
    } finally { core.cleanup(); }
  });

  test("ZEROGPT_API_KEY: official mode; the key is sent upstream and never appears in responses or config", async () => {
    const core = await makeAccounts({ aiDetect: { fetch: fakeFetch }, env: { ZEROGPT_API_KEY: "sk-test-key-123" } });
    try {
      await seedUsers(core);
      const f = await seedProject(core);
      calls.length = 0;
      const r = await post(core, "eve", f, { text: TEXT });
      expect(r.status).toBe(200);
      expect((calls[0]!.init.headers as Record<string, string>).ApiKey).toBe("sk-test-key-123");
      expect(await r.text()).not.toContain("sk-test-key-123");
      const cfg = await (await core.as("eve", "/api/config")).text();
      expect(cfg).not.toContain("sk-test-key-123");
      expect(JSON.parse(cfg).aiDetect.official).toBe(true);
    } finally { core.cleanup(); }
  });

  test("AUTH_MODE=none: open server, the feature works without a session", async () => {
    const core = await makeCore({ aiDetect: { fetch: fakeFetch } });
    try {
      const p = await core.store.createProject({ name: "open" });
      const r = await core.app.request(`/api/projects/${p.id}/ai-check`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: TEXT }) });
      expect(r.status).toBe(200);
    } finally { core.cleanup(); }
  });

  test("environment parsing", () => {
    expect(loadAiDetectConfig({})).toEqual({ enabled: true, zerogptApiKey: null, perMin: 6, perHour: 60, maxConcurrent: 3 });
    expect(loadAiDetectConfig({ AI_DETECT: "OFF" }).enabled).toBe(false);
    expect(loadAiDetectConfig({ ZEROGPT_API_KEY: "  k " }).zerogptApiKey).toBe("k");
    expect(() => loadAiDetectConfig({ AI_DETECT: "maybe" })).toThrow(/AI_DETECT/);
    expect(() => loadAiDetectConfig({ AI_DETECT_PER_MIN: "-1" })).toThrow(/AI_DETECT_PER_MIN/);
  });
});
