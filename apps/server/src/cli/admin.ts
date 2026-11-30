#!/usr/bin/env bun
/**
 * Admin CLI (a separate process that works on the same SQLite file as the server).
 *
 *   bun run admin reset-password <username>                          one-time temporary password (must be changed at next sign-in),
 *                                                                    signs the user out everywhere and clears their lockouts
 *   bun run admin create-user <username> [--admin] [--password <pw>] [--name <display name>]
 *                                                                    without --password a temporary one is generated and printed
 *   bun run admin list-users
 *
 *   docker compose exec app typst-collab-admin reset-password admin     (the image's wrapper for `bun /app/apps/server/src/cli/admin.ts`)
 *
 * Reads DATA_DIR (and the other AUTH_* variables) from the environment like the server does.
 */
import { createUser } from "../auth/admin";
import { loadAuthConfig } from "../auth/config";
import { AuthService } from "../auth/service";
import { temporaryPassword } from "../auth/tokens";
import { openDb } from "../core/db";
import { loadConfig } from "../core/config";
import { AppError } from "../core/errors";

const USAGE = `usage:
  typst-collab-admin reset-password <username>
  typst-collab-admin create-user <username> [--admin] [--password <pw>] [--name <display name>]
  typst-collab-admin list-users`;

function parseCreate(args: string[]) {
  let admin = false, password: string | undefined, name: string | undefined;
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--admin") admin = true;
    else if (a === "--password") password = args[++i];
    else if (a === "--name") name = args[++i];
    else if (a.startsWith("--")) return null;
    else positional.push(a);
  }
  if (positional.length !== 1 || (args.includes("--password") && password === undefined) || (args.includes("--name") && name === undefined)) return null;
  return { username: positional[0]!, admin, password, name };
}

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  const known = cmd === "reset-password" ? rest.length === 1 : cmd === "list-users" ? rest.length === 0 : cmd === "create-user" ? parseCreate(rest) !== null : false;
  if (!known) { console.error(USAGE); return 2; }

  const env = { ...process.env };
  const config = loadConfig(env);
  const db = openDb(`${config.dataDir}/typst-collab.db`);
  try {
    const auth = new AuthService({ db, config: loadAuthConfig({ ...env, AUTH_MODE: "accounts" }), publicUrl: null, version: "cli" });
    if (cmd === "list-users") {
      const users = auth.users.list();
      if (!users.length) console.log("(no users yet: start the server once to create the administrator)");
      for (const u of users) console.log([u.username.padEnd(20), u.role.padEnd(6), u.disabled ? "disabled" : "enabled ", u.must_change_password ? "must-change-password" : ""].join(" ").trimEnd());
      return 0;
    }
    if (cmd === "create-user") {
      const o = parseCreate(rest)!;
      if (auth.users.enabledAdmins() === 0 && !o.admin) { console.error("There is no administrator yet: create the first account with --admin (or start the server once to create admin/admin)."); return 1; }
      try {
        const { user, temporaryPassword: temp } = await createUser(auth, { username: o.username, displayName: o.name, role: o.admin ? "admin" : "user", password: o.password });
        console.log(`Created ${user.role} "${user.username}".`);
        if (temp) console.log(`Temporary password: ${temp}\nThe user must choose a new password at the first sign-in.`);
        return 0;
      } catch (e) {
        if (e instanceof AppError) { console.error(e.message); return 1; }
        throw e;
      }
    }
    const username = rest[0]!;
    const password = temporaryPassword();
    const user = await auth.resetPassword(username, password);
    if (!user) {
      const names = auth.users.list().map((u) => u.username);
      console.error(`No such user: ${username}${names.length ? `\nExisting users: ${names.join(", ")}` : "\n(There are no users yet: start the server once to create the administrator.)"}`);
      return 1;
    }
    console.log(`Temporary password for "${user.username}": ${password}`);
    console.log("Sign in with it; you will be asked to choose a new password. All sessions of this user were signed out.");
    return 0;
  } finally {
    db.close();
  }
}

// Quiet and clean: run directly (`bun src/cli/admin.ts`, or the image's `typst-collab-admin`), failures are one line and an exit code, never a stack.
try {
  process.exit(await main(process.argv.slice(2)));
} catch (e) {
  console.error(`error: ${e instanceof Error ? e.message : String(e)}`);
  if (process.env.LOG_LEVEL === "debug" && e instanceof Error && e.stack) console.error(e.stack);
  process.exit(1);
}
