import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { AppError } from "../core/errors";
import type { AppContext } from "../context";
import { mount } from "./index";
import { createCompileService } from "./service";
import { Coalescer, Semaphore } from "./sync";
import { createFakeStore } from "./testing/fake-store";
import { testConfig } from "./testing/config";

const gate = () => { let open!: () => void; const p = new Promise<void>((r) => (open = r)); return { p, open }; };
const code = (e: unknown) => (e as { code?: string }).code;

describe("Semaphore", () => {
  test("runs at most `limit` tasks at once, FIFO", async () => {
    const s = new Semaphore(2);
    const order: number[] = [];
    let running = 0, peak = 0;
    const g = gate();
    const jobs = [1, 2, 3, 4].map((i) => s.run(async () => { running++; peak = Math.max(peak, running); order.push(i); await g.p; running--; }));
    await Bun.sleep(5);
    expect(running).toBe(2);
    g.open();
    await Promise.all(jobs);
    expect(peak).toBe(2);
    expect(order).toEqual([1, 2, 3, 4]);
  });

  test("rejects beyond maxQueue and after maxWaitMs, without leaking slots", async () => {
    const s = new Semaphore(1, { maxQueue: 1, maxWaitMs: 30, overloaded: () => new Error("busy") });
    const g = gate();
    const first = s.run(() => g.p);
    const queued = s.run(async () => "late").catch((e: Error) => e.message);
    await expect(s.run(async () => "x")).rejects.toThrow("busy"); // queue full
    expect(await queued).toBe("busy"); // waited > 30 ms
    expect(s.queued).toBe(0);
    g.open();
    await first;
    expect(await s.run(async () => "ok")).toBe("ok"); // the slot is free again
  });

  test("a waiter whose signal aborts leaves the queue and never runs; the others keep their order", async () => {
    const s = new Semaphore(1);
    const g = gate();
    const ran: string[] = [];
    const first = s.run(() => g.p);
    const ctl = new AbortController();
    const gone = s.run(async () => { ran.push("gone"); }, ctl.signal).catch((e) => code(e));
    const kept = s.run(async () => { ran.push("kept"); });
    expect(s.queued).toBe(2);
    ctl.abort();
    expect(await gone).toBe("client_closed");
    expect(s.queued).toBe(1);
    g.open();
    await first; await kept;
    expect(ran).toEqual(["kept"]);
    await expect(s.run(async () => 1, AbortSignal.abort())).rejects.toMatchObject({ code: "client_closed" }); // already aborted: not even queued
  });
});

describe("Coalescer with abort", () => {
  test("a run is aborted only when its last waiter leaves; an aborted follow-up never starts", async () => {
    const c = new Coalescer<string>();
    const started: string[] = [];
    const aborted: string[] = [];
    const job = (name: string, ms: number) => async (signal: AbortSignal) => {
      started.push(name);
      await new Promise<void>((r) => { const t = setTimeout(r, ms); signal.addEventListener("abort", () => { clearTimeout(t); aborted.push(name); r(); }); });
      return name;
    };
    const a = new AbortController(), b = new AbortController();
    const p1 = c.run("k", job("one", 40), a.signal);
    const p2 = c.run("k", job("two", 40), b.signal); // follow-up
    const p3 = c.run("k", job("never", 40)); // shares the follow-up (no signal: it never leaves)
    a.abort();
    expect(await p1.catch(code)).toBe("client_closed");
    await Bun.sleep(5);
    expect(aborted).toEqual(["one"]); // its only waiter left
    b.abort(); // the follow-up still has p3 waiting: it must run
    expect(await p2.catch(code)).toBe("client_closed");
    expect(await p3).toBe("two");
    expect(started).toEqual(["one", "two"]);
    // follow-up with nobody left is skipped
    const x = new AbortController(), y = new AbortController();
    const q1 = c.run("z", job("first", 30), x.signal);
    const q2 = c.run("z", job("skipped", 30), y.signal);
    y.abort();
    expect(await q2.catch(code)).toBe("client_closed");
    expect(await q1).toBe("first");
    await Bun.sleep(10);
    expect(started).not.toContain("skipped");
  });
});

describe("Coalescer: re-request after cancel", () => {
  test("a new caller arriving after the follow-up was abandoned gets a real run, not the cancellation", async () => {
    const c = new Coalescer<string>();
    const gateA = gate();
    const first = c.run("k", async () => { await gateA.p; return "a"; });
    const b = new AbortController();
    const second = c.run("k", async () => "b", b.signal);
    b.abort();
    expect(await second.catch(code)).toBe("client_closed");
    const third = c.run("k", async () => "c"); // the browser re-requested
    gateA.open();
    expect(await first).toBe("a");
    expect(await third).toBe("c");
  });
});

describe("compile queue (fake typst)", () => {
  const dir = mkdtempSync(join(tmpdir(), "compile-queue-"));
  const log = join(dir, "log");
  const fake = join(dir, "fake-typst.sh");
  // logs "start <main>", sleeps SLEEP seconds, logs "end <main>", then writes an (empty) output file like typst would
  writeFileSync(fake, `#!/bin/sh\nfor a; do last=$a; main=$prev; prev=$a; done\necho "start $main" >> "${log}"\nsleep \${TYPST_FAKE_SLEEP:-1}\necho "end $main" >> "${log}"\n: > "$last"\n`);
  chmodSync(fake, 0o755);
  writeFileSync(log, "");
  const store = createFakeStore();
  const SLOTS = Math.max(2, Math.min(4, availableParallelism()));
  const lines = () => readFileSync(log, "utf8").split("\n").filter(Boolean);
  const starts = () => lines().filter((l) => l.startsWith("start ")).map((l) => l.slice(6));
  const ends = () => lines().filter((l) => l.startsWith("end ")).map((l) => l.slice(4));
  const setup = (runtime: Partial<ReturnType<typeof testConfig>["runtime"]>, sleepS: string) => {
    process.env.TYPST_FAKE_SLEEP = sleepS;
    writeFileSync(log, "");
    const config = { ...testConfig(dir), typstBin: fake };
    config.runtime = { ...config.runtime, ...runtime };
    return { config, compile: createCompileService({ config, store }) };
  };
  afterAll(() => { delete process.env.TYPST_FAKE_SLEEP; store.dispose(); rmSync(dir, { recursive: true, force: true }); });
  const until = async (f: () => boolean, ms = 8000) => { for (const t = Date.now(); !f() && Date.now() - t < ms;) await Bun.sleep(10); expect(f()).toBe(true); };

  test("past COMPILE_QUEUE_MAX waiting jobs: 503 busy + Retry-After at once; the queue drains normally", async () => {
    const { config, compile } = setup({ compileQueueMax: 2, compileQueueTimeoutS: 0 }, "0.6");
    const id = (await store.createProject({ name: "q" })).id;
    const app = new Hono();
    app.onError((e, c) => (e instanceof AppError ? c.json({ error: { code: e.code } }, e.status as 400, (e.details as { retryAfterSec?: number })?.retryAfterSec ? { "retry-after": String((e.details as { retryAfterSec: number }).retryAfterSec) } : {}) : c.text(String(e), 500)));
    void mount(app, { config, store, compile, identityFromRequest: () => ({ name: "t", icon: "fox", color: "#000" }) } satisfies AppContext);
    const ok = Array.from({ length: SLOTS + 2 }, (_, i) => compile.check(id, `m${i}.typ`)); // SLOTS running + 2 waiting
    await until(() => starts().length === SLOTS);
    const t0 = performance.now();
    const res = await app.request(`/api/projects/${id}/check?main=overflow.typ`);
    expect(performance.now() - t0).toBeLessThan(1500); // (immediately: nowhere near the 0.6 s a compile takes)
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("5");
    expect(await res.json()).toEqual({ error: { code: "busy" } });
    await expect(compile.check(id, "overflow2.typ")).rejects.toMatchObject({ status: 503, code: "busy" });
    for (const r of await Promise.all(ok)) expect(r.ok).toBe(true); // everything that was admitted completes
    expect(starts()).not.toContain("overflow.typ");
    expect((await compile.check(id, "after.typ")).ok).toBe(true); // and the service recovered
  }, 30_000);

  test("a job that waits longer than COMPILE_QUEUE_TIMEOUT_S fails with 503 busy (and leaves the queue)", async () => {
    const { compile } = setup({ compileQueueMax: 10, compileQueueTimeoutS: 1 }, "2.2");
    const id = (await store.createProject({ name: "t" })).id;
    const running = Array.from({ length: SLOTS }, (_, i) => compile.check(id, `r${i}.typ`));
    await until(() => starts().length === SLOTS);
    const t0 = performance.now();
    const err = await compile.check(id, "late.typ").catch((e) => e);
    expect(err).toMatchObject({ status: 503, code: "busy" });
    expect(performance.now() - t0).toBeGreaterThan(900);
    expect(performance.now() - t0).toBeLessThan(6000);
    await Promise.all(running);
    expect(starts()).not.toContain("late.typ"); // it never ran after the 503
  }, 30_000);

  test("queued compiles are cancelled when the requester goes away; a running one is killed once nobody waits for it", async () => {
    const { compile } = setup({ compileQueueMax: 64, compileQueueTimeoutS: 45 }, "1.2");
    const id = (await store.createProject({ name: "c" })).id;
    const hold = Array.from({ length: SLOTS }, (_, i) => compile.check(id, `hold${i}.typ`)); // occupy every slot
    await until(() => starts().length === SLOTS);
    const ctl = new AbortController();
    const queued = Array.from({ length: 5 }, (_, i) => compile.check(id, `queued${i}.typ`, ctl.signal).catch(code));
    const survivor = compile.check(id, "survivor.typ");
    await Bun.sleep(50);
    ctl.abort();
    expect(await Promise.all(queued)).toEqual(Array(5).fill("client_closed"));
    await Promise.all(hold);
    expect((await survivor).ok).toBe(true);
    expect(starts().filter((s) => s.startsWith("queued"))).toEqual([]); // never spawned
    // a running compile whose only waiter left is killed (no "end" line) ...
    const solo = new AbortController();
    const running = compile.check(id, "solo.typ", solo.signal).catch(code);
    await until(() => starts().includes("solo.typ"));
    solo.abort();
    expect(await running).toBe("client_closed");
    await Bun.sleep(1500);
    expect(ends()).not.toContain("solo.typ");
    // ... but a shared one keeps running while another caller still waits
    const a = new AbortController();
    const shared1 = compile.check(id, "shared.typ", a.signal).catch(code);
    const shared2 = compile.check(id, "shared.typ"); // coalesced onto the same run? (it arrives during it: follow-up) -> use a second waiter on the same key before start
    a.abort();
    expect(await shared1).toBe("client_closed");
    expect((await shared2).ok).toBe(true);
  }, 40_000);

  test("REST: a client that disconnects while its compile is queued never causes typst to run", async () => {
    const { config, compile } = setup({ compileQueueMax: 64, compileQueueTimeoutS: 45 }, "1.2");
    const id = (await store.createProject({ name: "rest" })).id;
    const app = new Hono();
    app.onError((e, c) => (e instanceof AppError ? c.json({ error: { code: e.code } }, e.status as 400) : c.text(String(e), 500)));
    void mount(app, { config, store, compile, identityFromRequest: () => ({ name: "t", icon: "fox", color: "#000" }) } satisfies AppContext);
    const server = Bun.serve({ port: 0, fetch: app.fetch });
    try {
      const url = (main: string) => `http://localhost:${server.port}/api/projects/${id}/check?main=${main}`;
      const hold = Array.from({ length: SLOTS }, (_, i) => fetch(url(`hold${i}.typ`)));
      await until(() => starts().length === SLOTS);
      const ctl = new AbortController();
      const waiting = fetch(url("abandoned.typ"), { signal: ctl.signal }).catch(() => "aborted");
      await Bun.sleep(150);
      ctl.abort();
      expect(await waiting).toBe("aborted");
      expect((await Promise.all(hold)).map((r) => r.status)).toEqual(Array(SLOTS).fill(200));
      await Bun.sleep(300);
      expect(starts()).not.toContain("abandoned.typ");
    } finally { server.stop(true); }
  }, 30_000);
});
