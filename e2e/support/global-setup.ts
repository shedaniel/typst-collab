/**
 * Starts everything the suite needs ITSELF, on random free ports with a throw-away data dir, and tears it down again:
 *
 *   - S3: a MinIO container (`docker run`, unique name, tmpfs, --rm) unless E2E_S3_ENDPOINT points at an existing server
 *   - the SPA: a production build into e2e/.run/web-dist (reused while newer than the sources), or E2E_WEB_DIST
 *   - five `bun apps/server/src/index.ts` processes (see ServerName in env.ts), each with its own DATA_DIR and S3 bucket
 *
 * It never uses ports 3000/5173/9000, `./data`, the repo `.env` or any docker volume of a developer's stack.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, copyFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ADMIN_PASSWORD, ARTIFACTS_DIR, E2E_DIR, REPO_ROOT, type ServerInfo, type ServerName, type StackInfo } from "./env.ts";

const MINIO_IMAGE = process.env.E2E_MINIO_IMAGE || "docker.io/bitnamilegacy/minio:2025.7.23-debian-12-r5";
const S3_USER = process.env.E2E_S3_ACCESS_KEY || "typstcollab";
const S3_SECRET = process.env.E2E_S3_SECRET_KEY || "change-me-minio-secret";

const log = (msg: string) => console.log(`[e2e] ${msg}`);

/**
 * `n` distinct free ports. The sockets stay open until all of them are chosen: closing each one at once lets the OS hand the same
 * port to the next caller, and two servers would fight over it.
 */
async function freePorts(n: number): Promise<number[]> {
  const holders = await Promise.all(Array.from({ length: n }, () => new Promise<ReturnType<typeof createServer>>((res, rej) => {
    const s = createServer();
    s.once("error", rej);
    s.listen(0, "127.0.0.1", () => res(s));
  })));
  const ports = holders.map((s) => (s.address() as { port: number }).port);
  await Promise.all(holders.map((s) => new Promise<void>((r) => s.close(() => r()))));
  return ports;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(what: string, probe: () => Promise<boolean>, timeoutMs: number, aborted?: () => string | null) {
  const t0 = Date.now();
  for (;;) {
    const dead = aborted?.();
    if (dead) throw new Error(`${what}: ${dead}`);
    try { if (await probe()) return; } catch { /* not up yet */ }
    if (Date.now() - t0 > timeoutMs) throw new Error(`${what}: not ready after ${Math.round(timeoutMs / 1000)}s`);
    await sleep(250);
  }
}

function newestMtime(path: string): number {
  let newest = 0;
  const walk = (p: string) => {
    let st;
    try { st = statSync(p); } catch { return; }
    if (st.isDirectory()) {
      if (/node_modules|\.vite|dist$/.test(p)) return;
      for (const e of readdirSync(p)) walk(join(p, e));
    } else newest = Math.max(newest, st.mtimeMs);
  };
  walk(path);
  return newest;
}

function buildWeb(): string {
  if (process.env.E2E_WEB_DIST) {
    const d = resolve(process.env.E2E_WEB_DIST);
    if (!existsSync(join(d, "index.html"))) throw new Error(`E2E_WEB_DIST=${d} has no index.html`);
    log(`using SPA build ${d}`);
    return d;
  }
  const out = join(E2E_DIR, ".run", "web-dist");
  const stamp = join(out, "build-id.txt");
  const web = join(REPO_ROOT, "apps/web");
  const sources = Math.max(newestMtime(join(web, "src")), newestMtime(join(web, "public")), newestMtime(join(REPO_ROOT, "packages/shared/src")),
    newestMtime(join(web, "index.html")), newestMtime(join(web, "vite.config.ts")), newestMtime(join(web, "package.json")));
  if (!process.env.E2E_REBUILD && existsSync(stamp) && statSync(stamp).mtimeMs > sources) { log(`reusing SPA build ${out} (newer than the sources; E2E_REBUILD=1 forces a rebuild)`); return out; }
  log("building the SPA (production) ...");
  const vite = join(web, "node_modules/.bin/vite");
  const bin = existsSync(vite) ? vite : join(REPO_ROOT, "node_modules/.bin/vite");
  if (!existsSync(bin)) throw new Error("vite not found: run `bun install --frozen-lockfile` in the repo root first");
  const r = spawnSync(bin, ["build", "--outDir", out, "--emptyOutDir"], { cwd: web, stdio: "inherit", env: process.env });
  if (r.status !== 0) throw new Error("SPA build failed");
  return out;
}

function resolveTool(envName: string, bin: string): string {
  if (process.env[envName]) return process.env[envName]!;
  const local = join(REPO_ROOT, ".tools", bin);
  if (existsSync(local)) return local;
  const which = spawnSync("which", [bin], { encoding: "utf8" });
  if (which.status === 0 && which.stdout.trim()) return which.stdout.trim();
  log(`${bin} not found: running scripts/fetch-tools.sh`);
  const r = spawnSync(join(REPO_ROOT, "scripts/fetch-tools.sh"), { stdio: "inherit" });
  if (r.status !== 0 || !existsSync(local)) throw new Error(`could not find or fetch ${bin} (set ${envName} or run scripts/fetch-tools.sh)`);
  return local;
}

function dockerUsable(): string | null {
  const r = spawnSync("docker", ["info", "--format", "{{.ServerVersion}}"], { encoding: "utf8", timeout: 20_000 });
  if (r.error || r.status !== 0) return "docker is not available";
  return null;
}

const children: ChildProcess[] = [];
let container: string | null = null;
let runDir = "";
let cleaned = false;

function removeContainerSync() {
  if (!container) return;
  spawnSync("docker", ["rm", "-f", container], { stdio: "ignore" });
  container = null;
}

async function stopChild(p: ChildProcess) {
  if (p.exitCode !== null || p.signalCode) return;
  p.kill("SIGTERM");
  const t0 = Date.now();
  while (p.exitCode === null && !p.signalCode && Date.now() - t0 < 12_000) await sleep(100);
  if (p.exitCode === null && !p.signalCode) p.kill("SIGKILL");
}

async function cleanup() {
  if (cleaned) return;
  cleaned = true;
  await Promise.all(children.map(stopChild));
  removeContainerSync();
  // keep the server logs next to the other artifacts (small, and invaluable when a test fails)
  try {
    const logs = join(ARTIFACTS_DIR, "server-logs");
    mkdirSync(logs, { recursive: true });
    for (const f of readdirSync(runDir)) if (f.endsWith(".log")) copyFileSync(join(runDir, f), join(logs, f));
  } catch { /* nothing to copy */ }
  if (process.env.E2E_KEEP) log(`E2E_KEEP set: leaving ${runDir}`);
  else if (runDir) rmSync(runDir, { recursive: true, force: true });
}

async function startMinio(): Promise<{ endpoint: string }> {
  const name = `tc-e2e-minio-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  log(`starting MinIO container ${name} (${MINIO_IMAGE})`);
  const r = spawnSync("docker", ["run", "-d", "--rm", "--name", name, "--label", "typst-collab-e2e=1", "-p", "127.0.0.1::9000",
    "-e", `MINIO_ROOT_USER=${S3_USER}`, "-e", `MINIO_ROOT_PASSWORD=${S3_SECRET}`, "--tmpfs", "/data:rw,mode=1777",
    "--entrypoint", "minio", MINIO_IMAGE, "server", "/data"], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`docker run failed: ${r.stderr || r.stdout}`);
  container = name;
  const port = spawnSync("docker", ["port", name, "9000/tcp"], { encoding: "utf8" }).stdout.split("\n").map((l) => l.trim()).find((l) => l.startsWith("127.0.0.1:") || l.startsWith("0.0.0.0:"));
  if (!port) throw new Error("could not read the mapped MinIO port");
  const endpoint = `http://127.0.0.1:${port.split(":").pop()}`;
  await waitFor("MinIO", async () => (await fetch(`${endpoint}/minio/health/live`)).ok, 90_000);
  return { endpoint };
}

interface Spec { name: ServerName; mode: "none" | "accounts"; adminReady: boolean; env: Record<string, string> }

export default async function globalSetup() {
  process.on("exit", () => { removeContainerSync(); for (const c of children) try { c.kill("SIGKILL"); } catch { /* gone */ } });
  mkdirSync(ARTIFACTS_DIR, { recursive: true });

  // ---- S3
  let s3Endpoint = process.env.E2E_S3_ENDPOINT;
  if (!s3Endpoint) {
    const why = dockerUsable();
    if (why) {
      const msg = `${why}: the e2e suite needs an S3 server. Install docker (a MinIO container is started for the run) or point E2E_S3_ENDPOINT / E2E_S3_ACCESS_KEY / E2E_S3_SECRET_KEY at one.`;
      if (process.env.E2E_SKIP_IF_NO_DOCKER) {
        log(`SKIPPING all tests: ${msg}`);
        process.env.E2E_STACK = JSON.stringify({ servers: {}, skipReason: msg } as unknown as StackInfo);
        return async () => {};
      }
      throw new Error(msg);
    }
  }

  runDir = mkdtempSync(join(tmpdir(), "tc-e2e-"));
  try {
    const [dist, typst, tinymist] = [buildWeb(), resolveTool("TYPST_BIN", "typst"), resolveTool("TINYMIST_BIN", "tinymist")];
    if (!s3Endpoint) s3Endpoint = (await startMinio()).endpoint;
    else log(`using S3 endpoint ${s3Endpoint} (buckets e2e-* are created and left behind)`);
    const fontDir = process.env.FONT_DIR ?? (existsSync(join(REPO_ROOT, ".tools/fonts")) ? join(REPO_ROOT, ".tools/fonts") : "");
    if (!fontDir) log("no font pack (.tools/fonts): documents using packaged fonts will warn; run scripts/fetch-fonts.sh for the exact CI setup");
    const bun = process.env.BUN_BIN || "bun";
    const runId = Math.random().toString(36).slice(2, 8);

    // Generous limits: every test shares one IP and (per worker) one admin account, which the production defaults would throttle.
    const relaxed = {
      RATE_LIMIT_API_PER_MIN: "1000000", RATE_LIMIT_HEAVY_PER_MIN: "1000000", RATE_LIMIT_MCP_PER_MIN: "1000000",
      MAX_WS_PER_IP: "2000", MAX_LSP_PER_USER: "100", LSP_MAX_SESSIONS: "300", MAX_COMPILES_PER_USER: "50", MAX_TOKENS_PER_USER: "200",
      COMPILE_QUEUE_MAX: "500", MAX_LINKS_PER_PROJECT: "100",
    };
    const accountsEnv = { AUTH_MODE: "accounts", ADMIN_USERNAME: "admin", ADMIN_PASSWORD, REGISTRATION: "closed", TRUST_PROXY: "0", ...relaxed };
    const specs: Spec[] = [
      { name: "none", mode: "none", adminReady: true, env: { AUTH_MODE: "none", ...relaxed } },
      { name: "accounts", mode: "accounts", adminReady: true, env: accountsEnv },
      // a second accounts instance for specs that change instance-wide settings (registration, limits); never shared with `accounts`
      { name: "admin", mode: "accounts", adminReady: true, env: accountsEnv },
      // tiny per-project file limit from the environment (the per-user quota is an admin override, tested on `admin`)
      { name: "limits", mode: "accounts", adminReady: true, env: { ...accountsEnv, MAX_FILES_PER_PROJECT: "3" } },
      // a fresh instance still in setup state: admin/admin, forced password change
      { name: "bootstrap", mode: "accounts", adminReady: false, env: { AUTH_MODE: "accounts", REGISTRATION: "closed", TRUST_PROXY: "0", ...relaxed } },
    ];

    const servers = {} as Record<ServerName, ServerInfo>;
    const ports = await freePorts(specs.length);
    await Promise.all(specs.map(async (spec, i) => {
      const dir = join(runDir, spec.name);
      mkdirSync(join(dir, "data"), { recursive: true });
      // an explicit, minimal environment: nothing from a developer's shell (AUTH_MODE, S3_*, DATA_DIR ...) can leak in
      const baseEnv: Record<string, string> = {
        PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? dir, TMPDIR: process.env.TMPDIR ?? tmpdir(),
        DATA_DIR: join(dir, "data"), PACKAGE_CACHE_DIR: process.env.E2E_PACKAGE_CACHE_DIR ?? join(runDir, "packages"), WEB_DIST_DIR: dist,
        S3_ENDPOINT: s3Endpoint!, S3_REGION: "us-east-1", S3_BUCKET: `e2e-${runId}-${spec.name}`, S3_ACCESS_KEY_ID: S3_USER, S3_SECRET_ACCESS_KEY: S3_SECRET, S3_FORCE_PATH_STYLE: "true",
        TYPST_BIN: typst, TINYMIST_BIN: tinymist, FONT_DIR: fontDir,
        ...spec.env,
      };
      // the port was free a moment ago; if something grabbed it in between, pick another and try again
      let port = ports[i]!;
      for (let attempt = 1; ; attempt++) {
        const url = `http://127.0.0.1:${port}`;
        const logFile = join(runDir, `${spec.name}.log`);
        const out = createWriteStream(logFile);
        const child = spawn(bun, [join(REPO_ROOT, "apps/server/src/index.ts")], { cwd: dir, env: { ...baseEnv, PORT: String(port), PUBLIC_URL: url }, stdio: ["ignore", "pipe", "pipe"] });
        child.stdout!.pipe(out); child.stderr!.pipe(out);
        children.push(child);
        let exited: string | null = null;
        child.once("exit", (code, sig) => { exited = `server exited early (code ${code}, signal ${sig})`; });
        try {
          await waitFor(`server ${spec.name}`, async () => (await fetch(`${url}/api/health`)).ok, 90_000, () => exited);
          servers[spec.name] = { name: spec.name, url, mode: spec.mode, adminReady: spec.adminReady };
          log(`server ${spec.name} (${spec.mode}) at ${url}`);
          return;
        } catch (e) {
          await new Promise((r) => setTimeout(r, 200)); // let the log stream flush
          const tail = existsSync(logFile) ? readFileSync(logFile, "utf8").split("\n").slice(-15).join("\n") : "";
          if (attempt < 3 && exited && /EADDRINUSE|address already in use|port .* in use/i.test(tail)) { port = (await freePorts(1))[0]!; continue; }
          throw new Error(`${(e as Error).message}\n--- last lines of ${logFile} ---\n${tail}`);
        }
      }
    }));

    const stack: StackInfo = { servers };
    process.env.E2E_STACK = JSON.stringify(stack);
    writeFileSync(join(runDir, "stack.json"), JSON.stringify(stack, null, 2));
    return async () => { await cleanup(); };
  } catch (e) {
    await cleanup();
    throw e;
  }
}
