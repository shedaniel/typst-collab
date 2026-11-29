import { loadConfig } from "./core/config";
import { createApp, serve } from "./core/app";
import { log } from "./core/log";
import { VERSION } from "./core/rest";

const config = loadConfig();
if (config.auth.mode === "none") log.info("AUTH_MODE=none: no authentication; anyone who can reach this server can read and edit every project.");
const core = await createApp({ config });
const server = serve(core.app, config.port);
log.info("typst-collab listening", {
  version: VERSION, port: server.port, dataDir: config.dataDir, publicUrl: config.publicUrl, s3: `${config.s3.endpoint}/${config.s3.bucket}`, web: config.webDistDir, auth: config.auth.mode,
});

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
