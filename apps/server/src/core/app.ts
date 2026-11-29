import type { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { InvalidPathError } from "@typst-collab/shared";
import type { AppConfig, AppContext, CompileService } from "../context";
import { mount as mountCite } from "../cite";
import { mount as mountCompile } from "../compile";
import { mount as mountLsp } from "../lsp";
import { mount as mountMcp } from "../mcp";
import { S3BlobStore, type BlobStore } from "./blobstore";
import { openDb } from "./db";
import { AppError } from "./errors";
import { identityFromRequest, ipFromRequest } from "./identity";
import { log } from "./log";
import { mountActivity } from "./activity-routes";
import { mountFonts } from "./fonts";
import { mountPackages } from "./packages";
import { mountRest } from "./rest";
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
  const blobs = opts.blobs ?? new S3BlobStore(config.s3);
  await blobs.ready();
  const db = opts.db ?? openDb(`${config.dataDir}/typst-collab.db`);
  const store = new ProjectStoreImpl({ config, db, blobs, ...opts.store });

  const ctx: AppContext = {
    config,
    store,
    compile: undefined as unknown as CompileService,
    identityFromRequest,
  };
  ctx.compile = await loadCompileService(ctx);

  const app = new Hono();
  app.use("*", cors({ origin: "*", allowHeaders: ["*"], exposeHeaders: ["X-Typst-Diagnostics", "Content-Disposition", "Content-Range", "ETag"], maxAge: 86400 }));
  app.use("*", async (c, next) => {
    const t0 = performance.now();
    await next();
    if (c.req.path === "/api/health") return;
    if (c.req.path.startsWith("/api/") && !c.res.headers.has("cache-control")) c.res.headers.set("cache-control", "no-store");
    log.info("http", {
      method: c.req.method, path: c.req.path, status: c.res.status, ms: Math.round(performance.now() - t0),
      ip: ipFromRequest(c.req.raw, (c.env as { server?: unknown } | undefined)?.server),
    });
  });

  app.onError((err, c) => {
    const body = (status: number, code: string, message: string, details?: unknown) =>
      c.json({ error: { code, message, ...(details !== undefined ? { details } : {}) } }, status as 400);
    if (err instanceof AppError) return body(err.status, err.code, err.message, err.details);
    if (err instanceof InvalidPathError) return body(400, "invalid_path", err.message);
    if (err instanceof HTTPException) return body(err.status, "http_error", err.message);
    log.error("unhandled error", { method: c.req.method, path: c.req.path, error: err });
    return body(500, "internal_error", "Internal server error");
  });
  app.notFound((c) => c.json({ error: { code: "not_found", message: `No route for ${c.req.method} ${c.req.path}` } }, 404));

  // core routes
  mountRest(app, ctx, store);
  mountActivity(app, store);
  await mountCite(app, ctx);
  mountPackages(app, config);
  mountFonts(app, config);
  const [guard, upgrade] = yjsWsHandlers(store.docs, store.repo);
  app.get("/ws/yjs/:projectId", guard, upgrade);

  if (opts.modules !== false) {
    for (const [name, mount] of [["compile", mountCompile], ["mcp", mountMcp], ["lsp", mountLsp]] as const) {
      try { await mount(app, ctx); } catch (e) { log.error("module failed to mount", { module: name, error: e }); }
    }
    if (config.webDistDir) mountSpa(app, config.webDistDir);
  }

  const close = () => { store.close(); db.close(); };
  return { app, ctx, store, db, close };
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
