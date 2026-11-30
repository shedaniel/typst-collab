import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { AppError } from "../core/errors";
import type { AppContext } from "../context";
import { mount } from "./index";
import { exec } from "./exec";
import { createCompileService, typstVersion } from "./service";
import { Coalescer, Semaphore } from "./sync";
import { createFakeStore } from "./testing/fake-store";
import { testConfig, testFontDir, typstBinary } from "./testing/config";

const haveTypst = typstBinary() !== null;
const dataDir = mkdtempSync(join(tmpdir(), "compile-test-"));
const store = createFakeStore();
const config = testConfig(dataDir);
const compile = createCompileService({ config, store });
const app = new Hono();
app.onError((e, c) => (e instanceof AppError ? c.json({ error: { code: e.code, message: e.message } }, e.status as 400) : c.text(String(e), 500)));
void mount(app, { config, store, compile, identityFromRequest: () => ({ name: "t", icon: "fox", color: "#000" }) } satisfies AppContext);

afterAll(() => {
  store.dispose();
  rmSync(dataDir, { recursive: true, force: true });
});

describe("exec", () => {
  test("timeout kills the whole process group", async () => {
    const started = performance.now();
    const r = await exec("sh", ["-c", "sleep 30 & echo $! ; wait"], { cwd: tmpdir(), timeoutMs: 300 });
    expect(r.timedOut).toBe(true);
    expect(performance.now() - started).toBeLessThan(3000);
    const childPid = Number(r.stdout.toString().trim());
    await Bun.sleep(100);
    expect(() => process.kill(childPid, 0)).toThrow();
  });
});

describe("sync helpers", () => {
  test("Semaphore limits concurrency", async () => {
    const sem = new Semaphore(2);
    let active = 0;
    let peak = 0;
    await Promise.all(Array.from({ length: 6 }, () => sem.run(async () => {
      peak = Math.max(peak, ++active);
      await Bun.sleep(10);
      active--;
    })));
    expect(peak).toBe(2);
  });

  test("Coalescer shares one follow-up run among late callers", async () => {
    const c = new Coalescer<number>();
    let runs = 0;
    const job = async () => {
      const n = ++runs;
      await Bun.sleep(20);
      return n;
    };
    const first = c.run("k", job);
    await Bun.sleep(1);
    const [a, b, c2] = await Promise.all([c.run("k", job), c.run("k", job), c.run("k", job)]);
    expect(await first).toBe(1);
    expect([a, b, c2]).toEqual([2, 2, 2]);
    expect(runs).toBe(2);
    expect(await c.run("k", job)).toBe(3);
  });
});

describe.skipIf(!haveTypst)("compile service (real typst)", () => {
  let id: string;
  beforeAll(async () => {
    id = (await store.createProject({ name: "Démo / Report: 1" })).id;
    await store.writeText(id, "main.typ", '#set page(width: 8cm, height: 5cm)\n= Hi\n#pagebreak()\nSecond page é\n');
  });

  test("typstVersion", async () => {
    expect(await typstVersion(config.typstBin)).toMatch(/^\d+\.\d+\.\d+/);
  });

  test("pdf compile", async () => {
    const out = await compile.compile(id, { format: "pdf" });
    expect(out.result).toMatchObject({ ok: true, pageCount: 2 });
    expect(out.files![0]!.name).toBe("output.pdf");
    expect(Buffer.from(out.files![0]!.data.subarray(0, 5)).toString()).toBe("%PDF-");
  });

  test("png pages and ppi", async () => {
    const out = await compile.compile(id, { format: "png", pages: [2], ppi: 50 });
    expect(out.result.pageCount).toBe(2);
    expect(out.files!.map((f) => f.name)).toEqual(["page-2.png"]);
    expect(Buffer.from(out.files![0]!.data.subarray(1, 4)).toString()).toBe("PNG");
    const all = await compile.compile(id, { format: "svg" });
    expect(all.files!.map((f) => f.name)).toEqual(["page-1.svg", "page-2.svg"]);
  });

  test("errors carry location, hints and no absolute paths", async () => {
    await store.writeText(id, "lib.typ", "#let g() = 1 + 2\n");
    await store.writeText(id, "main.typ", '#import "lib.typ": g\n#image("nope.png")\n');
    const out = await compile.compile(id, { format: "pdf" });
    expect(out.files).toBeUndefined();
    expect(out.result.ok).toBe(false);
    const d = out.result.diagnostics[0]!;
    expect(d).toMatchObject({ severity: "error", file: "main.typ", line: 2, column: 8 });
    expect(d.message).toContain("file not found");
    expect(d.message).not.toContain(tmpdir());
  });

  test("warnings do not fail; check() returns diagnostics only", async () => {
    await store.writeText(id, "main.typ", '#set text(font: "Nonexistent Font")\nhello\n#lorem(2)\n');
    const r = await compile.check(id);
    expect(r.ok).toBe(true);
    expect(r.pageCount).toBe(1);
    expect(r.diagnostics[0]).toMatchObject({ severity: "warning", file: "main.typ", line: 1 });
  });

  test("font search path: project fonts/ first, then FONT_DIR", async () => {
    const log = join(dataDir, "args.log");
    const spy = join(dataDir, "spy-typst.sh");
    await Bun.write(spy, `#!/bin/sh\nprintf '%s\\n' "$@" > "${log}"\nexec "${config.typstBin}" "$@"\n`);
    chmodSync(spy, 0o755);
    const withPack = createCompileService({ config: { ...config, typstBin: spy, fontDir: "/opt/pack" }, store });
    await store.writeText(id, "main.typ", "plain\n");
    await withPack.check(id);
    const args = (await Bun.file(log).text()).split("\n");
    const fp = args.flatMap((a, i) => (a === "--font-path" ? [args[i + 1]] : []));
    expect(fp).toEqual(["fonts", "/opt/pack"]);

    const without = createCompileService({ config: { ...config, typstBin: spy, fontDir: null }, store });
    await without.check(id);
    const args2 = (await Bun.file(log).text()).split("\n");
    expect(args2.filter((a) => a === "--font-path")).toHaveLength(1);
  });

  test.skipIf(!testFontDir())("font pack families resolve (no 'unknown font family')", async () => {
    await store.writeText(id, "main.typ", '#set text(font: "New Computer Modern Sans")\nHello\n#text(font: "Inter")[x] #text(font: "Noto Sans CJK SC")[字] #text(font: "Libertinus Math")[y]\n#text(font: "Definitely Not A Font")[z]\n');
    const r = await compile.check(id);
    expect(r.ok).toBe(true);
    const unknown = r.diagnostics.filter((d) => d.message.includes("unknown font family")).map((d) => d.message);
    expect(unknown).toHaveLength(1);
    expect(unknown[0]).toContain("definitely not a font");
  });

  test("custom main, unknown project, bad path", async () => {
    await store.writeText(id, "other.typ", "#panic(\"boom\")\n");
    expect((await compile.check(id, "other.typ")).diagnostics[0]!.message).toContain("boom");
    await expect(compile.check("missing")).rejects.toMatchObject({ code: "not_found" });
    await expect(compile.check(id, "../x.typ")).rejects.toMatchObject({ code: "invalid_request" });
  });

  test("requests arriving during a run get a fresh run that sees the latest content", async () => {
    // typst that lingers after it has read its input, so the first run is still in flight when the second request arrives
    const slow = join(dataDir, "slow-typst.sh");
    const done = join(dataDir, "slow-typst.done");
    rmSync(done, { force: true });
    await Bun.write(slow, `#!/bin/sh\n"${config.typstBin}" "$@"; code=$?; touch "${done}"; sleep 1; exit $code\n`);
    chmodSync(slow, 0o755);
    const slowCompile = createCompileService({ config: { ...config, typstBin: slow }, store });
    await store.writeText(id, "main.typ", "one\n");
    const a = slowCompile.check(id);
    // wait until the first run has really read its input (a fixed sleep fails on a CPU-starved machine where typst starts late)
    for (let i = 0; i < 1500 && !existsSync(done); i++) await Bun.sleep(10);
    expect(existsSync(done)).toBe(true);
    await store.writeText(id, "main.typ", '#panic("two")\n');
    const [first, second] = await Promise.all([a, slowCompile.check(id), slowCompile.check(id)]);
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(false);
  }, 20_000);

  test("project packages are cached on the shared volume", async () => {
    await store.writeText(id, "main.typ", '#import "@preview/oxifmt:0.2.1": strfmt\n#strfmt("{}", 1)\n');
    const r = await compile.check(id);
    expect(r.ok).toBe(true);
    expect(existsSync(join(config.packageCacheDir, "typst", "preview", "oxifmt", "0.2.1", "typst.toml"))).toBe(true);
  }, 60_000);

  test("REST: export.pdf", async () => {
    await store.writeText(id, "main.typ", "= Ok\n");
    const res = await app.request(`/api/projects/${id}/export.pdf`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    const cd = res.headers.get("content-disposition")!;
    expect(cd).toStartWith("attachment; filename=\"D_mo _ Report_ 1.pdf\"");
    expect(cd).toContain("filename*=UTF-8''D%C3%A9mo%20_%20Report_%201.pdf");
    expect(res.headers.get("x-typst-diagnostics")).toContain('"ok":true');
    expect(new Uint8Array(await res.arrayBuffer()).byteLength).toBeGreaterThan(100);
  });

  test("REST: compile, check, pages", async () => {
    await store.writeText(id, "main.typ", "= A\n#pagebreak()\nB\n");
    const post = (body: unknown, q = "") => app.request(`/api/projects/${id}/compile${q}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
    expect((await post({ format: "pdf" })).headers.get("content-type")).toBe("application/pdf");
    const json = (await (await post({ format: "png", ppi: 40 }, "?json=1")).json()) as { result: { pageCount: number }; files: { name: string; data: string }[] };
    expect(json.result.pageCount).toBe(2);
    expect(json.files.map((f) => f.name)).toEqual(["page-1.png", "page-2.png"]);
    expect((await post({ format: "png" })).headers.get("content-type")).toBe("application/json");
    expect((await post({ format: "docx" })).status).toBe(400);
    expect((await app.request(`/api/projects/nope/check`)).status).toBe(404);

    const check = (await (await app.request(`/api/projects/${id}/check`)).json()) as { ok: boolean };
    expect(check.ok).toBe(true);
    const page = await app.request(`/api/projects/${id}/pages/2.png?ppi=30`);
    expect(page.headers.get("content-type")).toBe("image/png");
    expect((await app.request(`/api/projects/${id}/pages/9.png`)).status).toBe(404);

    await store.writeText(id, "main.typ", "#panic(\"x\")");
    const bad = await app.request(`/api/projects/${id}/export.pdf`);
    expect(bad.status).toBe(422);
    expect(((await bad.json()) as { ok: boolean }).ok).toBe(false);
  });
});
