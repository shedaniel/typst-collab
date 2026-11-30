import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync } from "node:zlib";

setDefaultTimeout(60_000);
const cleanups: (() => void)[] = [];
afterEach(() => { for (const c of cleanups.splice(0).reverse()) { try { c(); } catch { /* gone */ } } });
const SERVER = join(import.meta.dir, "../src/index.ts");
const CLI = join(import.meta.dir, "../src/cli/admin.ts");

/** A minimal S3 stand-in: the server only needs `HEAD /<bucket>` to succeed at start. */
function fakeS3() {
  const s = Bun.serve({ port: 0, fetch: () => new Response(null, { status: 200 }) });
  cleanups.push(() => s.stop(true));
  return `http://127.0.0.1:${s.port}`;
}
const env = (extra: Record<string, string>) => {
  const dir = mkdtempSync(join(tmpdir(), "startup-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  // (a clean environment: nothing of the developer's shell leaks into what is under test)
  return { PATH: process.env.PATH!, HOME: process.env.HOME!, DATA_DIR: dir, PORT: "0", FONT_DIR: "", ...extra };
};
async function run(cmd: string[], e: Record<string, string>, ms = 20_000) {
  const p = Bun.spawn(cmd, { env: e, stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => p.kill(), ms);
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  clearTimeout(timer);
  return { out, err, code };
}
/** Start the server, collect its output until `until` matches (or it exits), then stop it. */
async function boot(e: Record<string, string>, until: RegExp) {
  const p = Bun.spawn(["bun", SERVER], { env: e, stdout: "pipe", stderr: "pipe" });
  cleanups.push(() => p.kill());
  let text = "";
  const read = async (s: ReadableStream<Uint8Array>) => { for await (const chunk of s as unknown as AsyncIterable<Uint8Array>) text += new TextDecoder().decode(chunk); };
  void read(p.stdout); void read(p.stderr);
  for (let i = 0; i < 400 && !until.test(text) && p.exitCode === null; i++) await Bun.sleep(50);
  await Bun.sleep(150);
  p.kill();
  await p.exited;
  return text;
}
const lines = (text: string) => text.split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l) as Record<string, any>);

describe("start-up failures are one line", () => {
  test("an invalid variable: `fatal: Invalid PORT ...`, exit 1, no stack trace", async () => {
    const r = await run(["bun", SERVER], env({ PORT: "99999", S3_ENDPOINT: "http://127.0.0.1:1" }));
    expect(r.code).toBe(1);
    expect(r.err.trim().split("\n")).toEqual(["fatal: Invalid PORT: 99999"]);
    expect(r.out).toBe("");
  });
  test("other invalid variables name themselves too", async () => {
    for (const [k, v] of [["AUTH_MODE", "maybe"], ["TRUST_PROXY", "lots"], ["LOGIN_MAX_PER_IP", "0"], ["MAX_COMPILE_MEM_MB", "-4"], ["REGISTRATION", "yes"]] as const) {
      const r = await run(["bun", SERVER], env({ [k]: v, S3_ENDPOINT: "http://127.0.0.1:1" }));
      expect([k, r.code, r.err.trim().split("\n").length, r.err.startsWith("fatal: ") && r.err.includes(k)]).toEqual([k, 1, 1, true]);
    }
  });
  test("a rejected ADMIN_PASSWORD fails BEFORE the S3 bucket is touched", async () => {
    let contacted = 0;
    const s3 = Bun.serve({ port: 0, fetch: () => { contacted++; return new Response(null, { status: 200 }); } });
    cleanups.push(() => s3.stop(true));
    const r = await run(["bun", SERVER], env({ ADMIN_PASSWORD: "admin123", S3_ENDPOINT: `http://127.0.0.1:${s3.port}` }));
    expect(r.code).toBe(1);
    expect(r.err.trim()).toMatch(/^fatal: Invalid ADMIN_PASSWORD: .+/);
    expect(r.err.trim().split("\n")).toHaveLength(1);
    expect(contacted).toBe(0);
  });
});

describe("start-up messages", () => {
  test("AUTH_MODE=none is a warning (visible at LOG_LEVEL=warn); the listening line says how the instance is configured", async () => {
    const out = await boot(env({ AUTH_MODE: "none", S3_ENDPOINT: fakeS3(), LOG_LEVEL: "warn" }), /AUTH_MODE=none/);
    expect(lines(out).find((l) => /AUTH_MODE=none/.test(l.msg))).toMatchObject({ level: "warn" });
    const full = await boot(env({ AUTH_MODE: "none", S3_ENDPOINT: fakeS3(), TRUST_PROXY: "2" }), /listening/);
    expect(lines(full).find((l) => l.msg === "typst-collab listening")).toMatchObject({ authMode: "none", trustProxy: 2, cookieSecure: "auto", setupRequired: false });
  });

  test("the default-password notice is a warning and is repeated on every start while setup is pending", async () => {
    const e = env({ AUTH_MODE: "accounts", S3_ENDPOINT: fakeS3(), LOG_LEVEL: "warn" });
    const first = lines(await boot(e, /setup pending/));
    expect(first.some((l) => l.level === "warn" && /default password "admin"/.test(l.msg) && /created the administrator/.test(l.msg))).toBe(true);
    expect(first.some((l) => l.level === "warn" && /^setup pending/.test(l.msg))).toBe(true);
    const second = lines(await boot(e, /setup pending/)); // an ordinary restart
    expect(second.filter((l) => /^setup pending/.test(l.msg))).toHaveLength(1);
    expect(second.some((l) => /created the administrator/.test(l.msg))).toBe(false);
    const info = lines(await boot({ ...e, LOG_LEVEL: "info" }, /listening/)).find((l) => l.msg === "typst-collab listening")!;
    expect(info).toMatchObject({ authMode: "accounts", setupRequired: true, trustProxy: 0 });
  });

  test("no setup reminder once the administrator chose a password (ADMIN_PASSWORD)", async () => {
    const e = env({ AUTH_MODE: "accounts", ADMIN_PASSWORD: "A-long-enough-passphrase-9", S3_ENDPOINT: fakeS3() });
    const out = lines(await boot(e, /listening/));
    expect(out.some((l) => /setup pending/.test(l.msg))).toBe(false);
    expect(out.find((l) => l.msg === "typst-collab listening")).toMatchObject({ setupRequired: false });
  });

  test("prebuilt .br files are reported as such, not as '0 precompressed files'", async () => {
    const dist = mkdtempSync(join(tmpdir(), "dist-"));
    cleanups.push(() => rmSync(dist, { recursive: true, force: true }));
    mkdirSync(join(dist, "assets"));
    writeFileSync(join(dist, "index.html"), "<!doctype html><title>x</title>");
    const js = "export const x = 1;\n".repeat(200);
    writeFileSync(join(dist, "assets", "app-abc.js"), js);
    writeFileSync(join(dist, "assets", "app-abc.js.br"), brotliCompressSync(js));
    const out = await boot(env({ AUTH_MODE: "none", S3_ENDPOINT: fakeS3(), WEB_DIST_DIR: dist }), /prebuilt brotli/);
    const msgs = lines(out).map((l) => l.msg);
    expect(msgs.some((m) => /prebuilt brotli/.test(m))).toBe(true);
    expect(msgs.some((m) => /static assets precompressed/.test(m))).toBe(false);
  });
});

describe("admin CLI", () => {
  test("a failing command prints only its message: no `$ bun` echo, no 'script exited' line, exit code 1", async () => {
    const r = await run(["bun", CLI, "reset-password", "nobody"], env({}));
    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err).toMatch(/^No such user: nobody/);
    expect(r.err).not.toMatch(/\$ bun|script|exited with code|error:/);
  });
  test("usage errors exit 2 with the usage text; list-users on an empty database says what to do", async () => {
    const e = env({});
    const u = await run(["bun", CLI, "frobnicate"], e);
    expect([u.code, u.err]).toEqual([2, expect.stringContaining("usage:")]);
    const l = await run(["bun", CLI, "list-users"], e);
    expect([l.code, l.out]).toEqual([0, expect.stringContaining("no users yet")]);
  });
  test("a bad variable is a one-line error, not a stack", async () => {
    const r = await run(["bun", CLI, "list-users"], env({ TRUST_PROXY: "many" }));
    expect(r.code).toBe(1);
    expect(r.err.trim()).toMatch(/^error: Invalid TRUST_PROXY/);
    expect(r.err.trim().split("\n")).toHaveLength(1);
  });
});
