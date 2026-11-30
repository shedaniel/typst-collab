import { loadConfig } from "./core/config";
import { createApp, serve } from "./core/app";
import { log } from "./core/log";
import { VERSION } from "./core/rest";

/** A start-up failure (bad configuration, S3 unreachable ...) is one readable line, not a stack trace; LOG_LEVEL=debug adds the stack. */
function fatal(e: unknown): never {
  const message = e instanceof Error ? e.message : String(e);
  console.error(`fatal: ${message}`);
  if (process.env.LOG_LEVEL === "debug" && e instanceof Error && e.stack) console.error(e.stack);
  process.exit(1);
}

let core: Awaited<ReturnType<typeof createApp>>;
let server: ReturnType<typeof serve>;
let config: ReturnType<typeof loadConfig>;
try {
  config = loadConfig(); // every environment variable is validated here, before anything is opened or created
  // warn, not info: LOG_LEVEL=warn must still show that this server is open
  if (config.auth.mode === "none") log.warn("AUTH_MODE=none: no authentication; anyone who can reach this server can read and edit every project.");
  core = await createApp({ config });
  server = serve(core.app, config.port);
} catch (e) {
  fatal(e);
}
const setupRequired = core.auth.setupRequired();
log.info("typst-collab listening", {
  version: VERSION, port: server.port, dataDir: config.dataDir, publicUrl: config.publicUrl, s3: `${config.s3.endpoint}/${config.s3.bucket}`, web: config.webDistDir,
  authMode: config.auth.mode, trustProxy: config.auth.trustProxy, cookieSecure: config.auth.cookieSecure, setupRequired,
});
// repeated at every start while it is true (the account was created on an earlier start, the log line of that moment is long gone)
if (setupRequired) log.warn(`setup pending: the administrator "${config.auth.adminUsername}" still has the default password "admin"; sign in once and choose a new one (everything else answers 403 setup_required until then). Set ADMIN_PASSWORD before the first start to avoid this.`);

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  log.info("shutting down", { signal });
  const force = setTimeout(() => { log.error("forced exit after timeout"); process.exit(1); }, 10_000);
  try {
    await server.stop(true); // drop open sockets (websocket peers reconnect elsewhere/later)
    core.close(); // flush Yjs state, workspaces, sqlite
  } catch (e) {
    log.error("error during shutdown", { error: e });
  }
  clearTimeout(force);
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
