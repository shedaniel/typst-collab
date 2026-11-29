/**
 * What the global setup publishes to the (worker) processes. Workers inherit `process.env` from the main process, so the
 * whole description of the running stack travels as one JSON string in E2E_STACK.
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const E2E_DIR = resolve(fileURLToPath(new URL("..", import.meta.url)));
export const REPO_ROOT = resolve(E2E_DIR, "..");
export const ARTIFACTS_DIR = resolve(E2E_DIR, "artifacts");

/** Password of the admin on every server except `bootstrap` (which starts as admin/admin to exercise the forced change). */
export const ADMIN_USER = "admin";
export const ADMIN_PASSWORD = "e2e-Admin-Passw0rd-1";
/** A password that passes the strength rules; used for every test account. */
export const USER_PASSWORD = "e2e-Tr1cky-Passw0rd-xyz";

/** Names of the servers the global setup starts. Each Playwright project is bound to one of them. */
export type ServerName = "none" | "accounts" | "admin" | "limits" | "bootstrap";

export interface ServerInfo {
  name: ServerName;
  url: string;
  mode: "none" | "accounts";
  /** Whether the admin account already has its final password (`bootstrap` does not). */
  adminReady: boolean;
}

export interface StackInfo {
  servers: Record<ServerName, ServerInfo>;
  /** When set, every test is skipped with this message (e.g. docker is missing and no S3 endpoint was given). */
  skipReason?: string;
}

export function readStack(): StackInfo {
  const raw = process.env.E2E_STACK;
  if (!raw) throw new Error("E2E_STACK is not set: the global setup did not run (run the suite through `playwright test`).");
  return JSON.parse(raw) as StackInfo;
}

/** Playwright project name -> server. */
export const PROJECT_SERVER: Record<string, ServerName> = {
  none: "none",
  accounts: "accounts",
  admin: "admin",
  limits: "limits",
  bootstrap: "bootstrap",
};
