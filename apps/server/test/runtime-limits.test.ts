import { afterEach, describe, expect, test } from "bun:test";
import { tinymistBinary } from "../src/compile/testing/config";
import { serve } from "../src/core/app";
import { makeAccounts, seedProject, seedUsers } from "./auth-helpers";
import { makeCore, sleep } from "./helpers";

const cleanups: (() => void)[] = [];
afterEach(() => { for (const c of cleanups.splice(0).reverse()) { try { c(); } catch { /* gone */ } } });

const haveTinymist = tinymistBinary() !== null;

describe.skipIf(!haveTinymist)("LSP_MAX_SESSIONS (global) next to MAX_LSP_PER_USER (per user)", () => {
  const opener = (port: number, projectId: string, headers: Record<string, string> = {}) => {
    const ws = new WebSocket(`ws://localhost:${port}/ws/lsp/${projectId}`, { headers } as never);
    const closed = new Promise<{ code: number; reason: string }>((r) => ws.addEventListener("close", (e) => r({ code: e.code, reason: e.reason })));
    cleanups.push(() => ws.close());
    return { ws, closed };
  };
  const stillOpen = async (p: { closed: Promise<unknown> }) => (await Promise.race([p.closed, sleep(400).then(() => "open")])) === "open";

  test("none mode: the server-wide cap closes the next socket with 1013; a freed slot is reusable", async () => {
    const core = await makeCore({ modules: true, env: { LSP_MAX_SESSIONS: "2", TINYMIST_BIN: tinymistBinary()! } });
    cleanups.push(() => core.cleanup());
    const server = serve(core.app, 0);
    cleanups.push(() => server.stop(true));
    const pid = (await core.store.createProject({ name: "lsp", templateId: "blank" })).id;
    const a = opener(server.port, pid), b = opener(server.port, pid);
    await sleep(600);
    expect(await stillOpen(a) && await stillOpen(b)).toBe(true);
    const c = opener(server.port, pid);
    expect(await Promise.race([c.closed, sleep(8000).then(() => null)])).toEqual({ code: 1013, reason: "too_many_lsp_sessions" });
    a.ws.close();
    await a.closed;
    await sleep(300);
    const d = opener(server.port, pid);
    expect(await stillOpen(d)).toBe(true);
  }, 40_000);

  test("accounts mode: the per-user cap answers first (4429), the global one for everybody else (1013)", async () => {
    const core = await makeAccounts({ modules: true, env: { LSP_MAX_SESSIONS: "2", MAX_LSP_PER_USER: "1", TINYMIST_BIN: tinymistBinary()! } });
    cleanups.push(() => core.cleanup());
    await seedUsers(core);
    const f = await seedProject(core);
    const server = serve(core.app, 0);
    cleanups.push(() => server.stop(true));
    const hdr = (who: string) => ({ cookie: core.cookieFor(who), origin: `http://localhost:${server.port}` });
    const eve1 = opener(server.port, f.pid, hdr("eve"));
    await sleep(500);
    const eve2 = opener(server.port, f.pid, hdr("eve"));
    expect(await Promise.race([eve2.closed, sleep(8000).then(() => null)])).toEqual({ code: 4429, reason: "too_many_lsp" });
    const alice = opener(server.port, f.pid, hdr("alice"));
    await sleep(500);
    const vic = opener(server.port, f.pid, hdr("vic"));
    expect(await Promise.race([vic.closed, sleep(8000).then(() => null)])).toEqual({ code: 1013, reason: "too_many_lsp_sessions" });
    expect(await stillOpen(eve1) && await stillOpen(alice)).toBe(true);
    // the refused sockets released their per-user / per-address slots: after eve1 leaves, vic can come in
    eve1.ws.close();
    await eve1.closed;
    await sleep(300);
    const vic2 = opener(server.port, f.pid, hdr("vic"));
    expect(await stillOpen(vic2)).toBe(true);
  }, 60_000);
});
