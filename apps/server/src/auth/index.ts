import type { AppContext } from "../context";
import { loadAuthConfig } from "./config";
import { openDb } from "../core/db";
import { AuthService } from "./service";

export { AuthService } from "./service";
export * from "./types";

let none: AuthService | undefined;

/**
 * The AuthService of a context. Contexts built by hand (unit tests of single modules) have none: they behave as `AUTH_MODE=none`,
 * served by a stand-in service that never touches the real database.
 */
export function authOf(ctx: Pick<AppContext, "auth">): AuthService {
  return ctx.auth ?? (none ??= new AuthService({ db: openDb(":memory:"), config: loadAuthConfig({ AUTH_MODE: "none" }), publicUrl: null, version: "test" }));
}
