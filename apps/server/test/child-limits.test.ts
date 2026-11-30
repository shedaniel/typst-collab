import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { childEnv } from "../src/compile/child-env";
import { onMemoryKill, watchMemory } from "../src/compile/memwatch";
import { exec } from "../src/compile/exec";
import { tinymistBinary, typstBinary } from "../src/compile/testing/config";
import { serve } from "../src/core/app";
import { loadRuntimeConfig } from "../src/core/runtime-config";
import { makeAccounts, seedUsers } from "./auth-helpers";
import { makeCore } from "./helpers";

setDefaultTimeout(60_000);
const cleanups: (() => void)[] = [];
afterEach(() => { for (const c of cleanups.splice(0).reverse()) { try { c(); } catch { /* gone */ } } });

describe("childEnv", () => {
  test("only an allowlist of the server's environment reaches typst / tinymist; secrets do not", () => {
    const env = childEnv({ NO_COLOR: "1", TYPST_PACKAGE_PATH: "/pk" }, {
      PATH: "/bin", HOME: "/h", LANG: "C", LC_ALL: "C", HTTPS_PROXY: "http://proxy:3128", NO_PROXY: "localhost", SSL_CERT_FILE: "/ca.pem",
      S3_SECRET_ACCESS_KEY: "s3secret", S3_ACCESS_KEY_ID: "id", ADMIN_PASSWORD: "pw", MINIO_ROOT_PASSWORD: "m", CLAUDE_CODE_MESSAGING_TOKEN: "t", AUTH_MODE: "accounts", DATA_DIR: "/data", TYPST_FONT_PATHS: "/fonts",
    });
    expect(env).toEqual({ PATH: "/bin", HOME: "/h", LANG: "C", LC_ALL: "C", HTTPS_PROXY: "http://proxy:3128", NO_PROXY: "localhost", SSL_CERT_FILE: "/ca.pem", TYPST_FONT_PATHS: "/fonts", NO_COLOR: "1", TYPST_PACKAGE_PATH: "/pk" });
  });

  test("a real child sees none of the server's secrets (by default exec() uses the allowlist too)", async () => {
    process.env.S3_SECRET_ACCESS_KEY_TEST_LEAK = "leak-me"; process.env.ADMIN_PASSWORD_TEST_LEAK = "leak-me-too";
    cleanups.push(() => { delete process.env.S3_SECRET_ACCESS_KEY_TEST_LEAK; delete process.env.ADMIN_PASSWORD_TEST_LEAK; });
    const r = await exec("env", [], { cwd: "/tmp", timeoutMs: 5000 });
    const text = r.stdout.toString();
    expect(text).toContain("PATH=");
    expect(text).not.toMatch(/leak-me|S3_|ADMIN_PASSWORD|MINIO_/);
    // and what the compile service really spawns (a stand-in typst that records its environment)
    const core = await makeCore({ modules: true });
    cleanups.push(() => core.cleanup());
    const out = join(core.dir, "env.out"), fake = join(core.dir, "typst-env.sh");
    writeFileSync(fake, `#!/bin/sh\nenv > "${out}"\nfor a; do last=$a; done\n: > "$last"\n`);
    chmodSync(fake, 0o755);
    core.config.typstBin = fake;
    const p = await core.store.createProject({ name: "env" });
    await core.ctx.compile.check(p.id);
    const seen = readFileSync(out, "utf8");
    expect(seen).toContain("TYPST_PACKAGE_CACHE_PATH=");
    expect(seen).not.toMatch(/leak-me|S3_SECRET|ADMIN_PASSWORD|MINIO_ROOT|DATA_DIR=/);
  });
});

describe("memory watchdog", () => {
  test("a process group above its limit is killed, the owner is told, and the kill is reported to listeners", async () => {
    const kills: unknown[] = [];
    const off = onMemoryKill((e) => kills.push(e));
    cleanups.push(off);
    const eat = "const a = []; for (let i = 0; i < 60; i++) a.push(Buffer.alloc(10 * 1024 * 1024, 1)); setTimeout(() => {}, 30000);";
    const t0 = performance.now();
    const r = await exec(process.execPath, ["-e", eat], { cwd: "/tmp", timeoutMs: 30_000, memory: { limitMb: 200, kind: "compile", projectId: "p1" } });
    expect(r.memoryKilled).toBeGreaterThan(200 * 1024 * 1024);
    expect(r.timedOut).toBe(false);
    expect(performance.now() - t0).toBeLessThan(15_000);
    expect(kills).toMatchObject([{ kind: "compile", projectId: "p1", limitBytes: 200 * 1048576 }]);
  });

  test("a child under its limit is left alone; limit 0 does not watch", async () => {
    const r = await exec(process.execPath, ["-e", "const b = Buffer.alloc(20 * 1024 * 1024, 1); setTimeout(() => {}, 1200)"], { cwd: "/tmp", timeoutMs: 10_000, memory: { limitMb: 800, kind: "compile" } });
    expect(r.memoryKilled).toBeUndefined();
    expect(r.code).toBe(0);
    const stop = watchMemory(process.pid, { limitMb: 0, kind: "lsp", onExceed: () => { throw new Error("must not fire"); } });
    stop();
  });

  test("the limits are configurable and validated", () => {
    expect(loadRuntimeConfig({})).toMatchObject({ maxCompileMemMb: 1024, maxLspMemMb: 1536 });
    expect(loadRuntimeConfig({ MAX_COMPILE_MEM_MB: "0", MAX_LSP_MEM_MB: "300" })).toMatchObject({ maxCompileMemMb: 0, maxLspMemMb: 300 });
    expect(() => loadRuntimeConfig({ MAX_COMPILE_MEM_MB: "-1" })).toThrow(/MAX_COMPILE_MEM_MB/);
  });
});

describe.skipIf(!typstBinary())("a compile that eats memory (real typst)", () => {
  test("is killed with a clear diagnostic, its slot is free again, and the hit is counted", async () => {
    const core = await makeAccounts({ modules: true, env: { MAX_COMPILE_MEM_MB: "300", MAX_COMPILES_PER_USER: "1" } });
    cleanups.push(() => core.cleanup());
    await seedUsers(core);
    const proj = await (await core.as("alice", "/api/projects", { json: { name: "oom" } })).json() as { id: string };
    await core.store.writeText(proj.id, "main.typ", "#let a = range(3000000000).map(x => (x, str(x), (x, x)))\n#a.len()\n");
    const t0 = performance.now();
    const res = await core.as("alice", `/api/projects/${proj.id}/check`);
    const body = await res.json() as { ok: boolean; diagnostics: { message: string }[] };
    expect(body.ok).toBe(false);
    expect(body.diagnostics[0]!.message).toMatch(/exceeded the memory limit \(300 MB\)/);
    expect(performance.now() - t0).toBeLessThan(20_000);
    // the slot (MAX_COMPILES_PER_USER=1, one typst slot) is free: a normal compile works right away
    await core.store.writeText(proj.id, "main.typ", "= fine\n");
    expect(((await (await core.as("alice", `/api/projects/${proj.id}/check`)).json()) as { ok: boolean }).ok).toBe(true);
    core.auth.limits.flushHits();
    const hits = core.auth.audit.list({ kind: "limit_hits" }).flatMap((e) => (e.detail as { hits: { kind: string; count: number }[] }).hits);
    expect(hits.find((h) => h.kind === "memory_limit")?.count).toBe(1);
  }, 90_000);
});

describe.skipIf(!tinymistBinary())("a language server over its memory limit (real tinymist)", () => {
  test("is killed and the socket closes with a clear reason", async () => {
    const core = await makeCore({ modules: true, env: { TINYMIST_BIN: tinymistBinary()!, MAX_LSP_MEM_MB: "1" } }); // (1 MB: tinymist starts bigger than that)
    cleanups.push(() => core.cleanup());
    const server = serve(core.app, 0);
    cleanups.push(() => server.stop(true));
    const p = await core.store.createProject({ name: "lsp-mem" });
    const ws = new WebSocket(`ws://localhost:${server.port}/ws/lsp/${p.id}`);
    const closed = await new Promise<{ code: number; reason: string }>((res) => { ws.addEventListener("close", (e) => res({ code: e.code, reason: e.reason })); setTimeout(() => res({ code: -1, reason: "timeout" }), 15_000); });
    expect(closed).toEqual({ code: 1011, reason: "Language server exceeded the memory limit (1 MB)" });
  });
});
