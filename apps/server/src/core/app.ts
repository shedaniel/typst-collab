import type { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { InvalidPathError } from "@typst-collab/shared";
import type { AppConfig, AppContext, CompileService } from "../context";
import { mountAdminRoutes } from "../auth/admin";
import { mountAuthRoutes } from "../auth/routes";
import { AuthService } from "../auth/service";
import { mountSharingRoutes } from "../auth/sharing";
import { mountTokenRoutes } from "../auth/tokens-routes";
import { mountUsageRoutes } from "../auth/usage-routes";
import { mountAuthorRoutes } from "../auth/authors";
import { apiRateLimit, buildCsp, inlineScriptHashes, originMiddleware, principalMiddleware, routeGuard, securityHeaders } from "../auth/middleware";
import { ipRedaction, redactTokens } from "../auth/redact";
import { mountAiDetect } from "../aidetect";
import { mount as mountCite } from "../cite";
import { mount as mountCompile } from "../compile";
import { mount as mountLsp } from "../lsp";
import { checkPassword } from "../auth/passwords";
import { onMemoryKill } from "../compile/memwatch";
import { mount as mountMcp } from "../mcp";
import { S3BlobStore, type BlobStore } from "./blobstore";
import { openDb } from "./db";
import { AppError } from "./errors";
import { log } from "./log";
import { mountActivity } from "./activity-routes";
import { mountFonts } from "./fonts";
import { mountPackages } from "./packages";
import { mountRest, VERSION } from "./rest";
import { mountThreads } from "./thread-routes";
import { mountSpa } from "./static";
import { ProjectStoreImpl, type StoreOptions } from "./store";
import { websocket } from "./ws";
import { yjsWsHandlers } from "./yjs-ws";

export interface CoreOptions {
  config: AppConfig;
  /** Defaults to the S3 store from `config.s3`. */
  blobs?: BlobStore;
  /** Defaults to `<dataDir>/typst-collab.db`. */
  db?: Database;
  store?: Partial<StoreOptions>;
  /** Mount compile/mcp/lsp modules and the SPA (default true). */
  modules?: boolean;
  /** Test hooks for the auth service (injectable clock). */
  auth?: { now?: () => number };
  /** Test hook: the fetch used for the AI-text detector (never the network in tests). */
  aiDetect?: { fetch?: (url: string, init: RequestInit) => Promise<Response> };
}

async function loadCompileService(ctx: Pick<AppContext, "config" | "store">): Promise<CompileService> {
  try {
    const spec = "../compile/service"; // optional until the compile module lands
    const mod = (await import(spec)) as { createCompileService: (c: Pick<AppContext, "config" | "store">) => CompileService };
    return mod.createCompileService(ctx);
  } catch (e) {
    log.warn("compile service unavailable", { error: (e as Error).message });
    const unavailable = () => { throw new AppError(501, "not_implemented", "Compile service is not installed"); };
    return { compile: unavailable, check: unavailable, exportCapabilities: unavailable, documentIndex: unavailable };
  }
}

/** Build the Hono app + AppContext (no listening socket). Used by index.ts and the tests. */
export async function createApp(opts: CoreOptions) {
  const { config } = opts;
  mkdirSync(config.dataDir, { recursive: true });
  const db = opts.db ?? openDb(`${config.dataDir}/typst-collab.db`);
  const accounts = config.auth.mode === "accounts";
  // Refuse a rejected ADMIN_PASSWORD now, before anything external is touched (the S3 bucket is created by `blobs.ready()`), not after.
  if (accounts && config.auth.adminPassword !== null && db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM users").get()!.n === 0) {
    const problem = checkPassword(config.auth.adminPassword);
    if (problem) throw new Error(`Invalid ADMIN_PASSWORD: ${problem.message}`);
  }
  const blobs = opts.blobs ?? new S3BlobStore(config.s3);
  await blobs.ready();
  let authRef: AuthService | undefined; // the guard needs the auth service, which needs the store's tables: wired right below
  const store = new ProjectStoreImpl({
    config, db, blobs,
    ...(accounts ? { guard: { check: (op, actor) => authRef?.limits.check(op, actor), maxUploadBytes: () => authRef?.limits.maxUploadBytes() ?? Infinity }, trackUsage: true } : {}),
    ...opts.store,
  });

  const auth = new AuthService({ db, config: config.auth, publicUrl: config.publicUrl, version: VERSION, now: opts.auth?.now });
  authRef = auth;
  auth.limits.attach(store.usage);
  await auth.bootstrap();
  const stopAuthMaintenance = auth.startMaintenance();
  const stopUsage = accounts && opts.store?.tickMs !== 0 ? store.usage.startBackground() : () => {}; // startup + hourly recompute, in small slices

  const ctx: AppContext = {
    config,
    store,
    compile: undefined as unknown as CompileService,
    identityFromRequest: (req, server) => auth.principalOf(req, server).identity,
    auth,
  };
  ctx.compile = await loadCompileService(ctx);

  const app = new Hono();
  // Order matters: security headers wrap everything (also error responses); the Origin check runs before any state is touched;
  // the principal is resolved once; the guard enforces ROUTE_POLICY before a handler runs.
  if (accounts) app.use("*", securityHeaders(auth, buildCsp(inlineScriptHashes(config.webDistDir))));
  if (accounts) {
    // same-origin by default; only ALLOWED_ORIGINS get CORS (credentialed)
    const allowed = new Set(config.auth.allowedOrigins);
    app.use("*", cors({ origin: (o) => (allowed.has(o) ? o : null), credentials: true, allowHeaders: [], exposeHeaders: ["X-Typst-Diagnostics", "Content-Disposition", "Content-Range", "ETag"], maxAge: 86400 }));
  } else {
    app.use("*", cors({ origin: "*", allowHeaders: ["*"], exposeHeaders: ["X-Typst-Diagnostics", "Content-Disposition", "Content-Range", "ETag"], maxAge: 86400 }));
  }
  app.use("*", async (c, next) => {
    const t0 = performance.now();
    await next();
    if (c.req.path === "/api/health") return;
    if (c.req.path.startsWith("/api/") && !c.res.headers.has("cache-control")) c.res.headers.set("cache-control", "no-store");
    log.info("http", {
      method: c.req.method, path: redactTokens(c.req.path), status: c.res.status, ms: Math.round(performance.now() - t0),
      ip: auth.clientIp(c.req.raw, (c.env as { server?: unknown } | undefined)?.server),
    });
  });
  if (accounts) app.use("*", originMiddleware(auth));
  app.use("*", principalMiddleware(auth));
  if (accounts) app.use("*", apiRateLimit(auth));
  app.use("*", ipRedaction(auth));
  app.use("*", routeGuard(auth));

  app.onError((err, c) => {
    const body = (status: number, code: string, message: string, details?: unknown) =>
      c.json({ error: { code, message, ...(details !== undefined ? { details } : {}) } }, status as 400);
    if (err instanceof AppError) {
      const wait = (err.details as { retryAfterSec?: number } | undefined)?.retryAfterSec;
      if ((err.status === 429 || err.status === 503) && wait) c.header("retry-after", String(wait));
      return body(err.status, err.code, err.message, err.details);
    }
    if (err instanceof InvalidPathError) return body(400, "invalid_path", err.message);
    if (err instanceof HTTPException) return body(err.status, "http_error", err.message);
    log.error("unhandled error", { method: c.req.method, path: redactTokens(c.req.path), error: err });
    return body(500, "internal_error", "Internal server error");
  });
  app.notFound((c) => c.json({ error: { code: "not_found", message: `No route for ${c.req.method} ${c.req.path}` } }, 404));

  // core routes
  mountAuthRoutes(app, auth, store);
  mountAdminRoutes(app, auth);
  mountSharingRoutes(app, auth, store);
  mountUsageRoutes(app, auth, store);
  mountAuthorRoutes(app, auth, store);
  mountTokenRoutes(app, auth, store);
  mountRest(app, ctx, store);
  mountThreads(app, ctx, store);
  mountAiDetect(app, ctx, { fetch: opts.aiDetect?.fetch });
  mountActivity(app, store, { auth });
  await mountCite(app, ctx);
  mountPackages(app, config);
  mountFonts(app, config);
  const [guard, upgrade] = yjsWsHandlers(store.docs, store.repo, auth, () => config.runtime.wsMaxBufferedMb);
  app.get("/ws/yjs/:projectId", guard, upgrade);

  if (opts.modules !== false) {
    for (const [name, mount] of [["compile", mountCompile], ["mcp", mountMcp], ["lsp", mountLsp]] as const) {
      try { await mount(app, ctx); } catch (e) { log.error("module failed to mount", { module: name, error: e }); }
    }
    if (config.webDistDir) {
      const workerCsp = accounts ? buildCsp(inlineScriptHashes(config.webDistDir), { workerEval: true }) : undefined;
      mountSpa(app, config.webDistDir, { headersFor: (file) => (workerCsp && /\.worker-[^/\\]*\.js$/.test(file) ? { "content-security-policy": workerCsp } : undefined) });
    }
  }

  // a child killed for its memory is counted in the aggregated `limit_hits` audit entries (kind `memory_limit`, charged to the project owner)
  const offMemory = onMemoryKill((e) => auth.limits.noteHit("memory_limit", e.projectId ? auth.access.ownerOf(e.projectId) ?? null : null));
  const close = () => { offMemory(); stopUsage(); store.usage.stop(); stopAuthMaintenance(); store.close(); db.close(); };
  return { app, ctx, store, db, auth, close };
}

/** Start Bun's HTTP + WebSocket server for `app`. */
export function serve(app: Hono, port: number) {
  return Bun.serve({
    port,
    fetch: (req, server) => app.fetch(req, { server }),
    websocket,
    maxRequestBodySize: 600 * 1024 * 1024,
    idleTimeout: 120,
  });
}
