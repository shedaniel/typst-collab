import type { MemberRole } from "@typst-collab/shared";
import { makeCore, type TestCore } from "./helpers";

export const ADMIN_PASSWORD = "correct horse battery";
export const PASSWORD = "Tr1cky-Passw0rd-xyz";
export const ORIGIN = "http://localhost";

export type Who = "anonymous" | "mona" | "oscar" | "vic" | "carl" | "eve" | "alice" | "admin" | "dan" | "guest-viewer" | "guest-commenter" | "guest-editor" | "guest-revoked" | "guest-expired" | "guest-other-project";
export const USERNAMES: Record<Exclude<Who, "anonymous" | "guest-viewer" | "guest-commenter" | "guest-editor" | "guest-revoked" | "guest-expired" | "guest-other-project">, string> = { mona: "mona", oscar: "oscar", vic: "vic", carl: "carl", eve: "eve", alice: "alice", admin: "admin", dan: "dan" };

export interface AccountsCore extends TestCore {
  /** `username` -> user id */
  ids: Record<string, string>;
  /** A fresh session cookie header value for a user (no password hashing involved). */
  cookieFor(username: string): string;
  /** Request as `who` (cookie + same-origin Origin header on mutating requests). */
  as(who: Who | string | null, path: string, init?: RequestInit & { json?: unknown; noOrigin?: boolean }): Promise<Response>;
  addUser(username: string, opts?: { role?: "admin" | "user"; password?: string }): Promise<string>;
}

export interface MakeAccountsOptions {
  env?: Record<string, string>;
  /** Keep the default admin/admin + setup state (no ADMIN_PASSWORD). */
  setup?: boolean;
  dir?: string;
  modules?: boolean;
  now?: () => number;
  blobs?: TestCore["blobs"];
  /** Fetch used by the AI-text detector (tests never reach the network). */
  aiDetect?: { fetch?: (url: string, init: RequestInit) => Promise<Response> };
}

export async function makeAccounts(o: MakeAccountsOptions = {}): Promise<AccountsCore> {
  const env: Record<string, string> = { AUTH_MODE: "accounts", TRUST_PROXY: "1", ...(o.setup ? {} : { ADMIN_PASSWORD }), ...o.env };
  const core = await makeCore({ env, modules: o.modules ?? false, auth: { now: o.now }, ...(o.dir ? { dir: o.dir } : {}), ...(o.blobs ? { blobs: o.blobs } : {}), ...(o.aiDetect ? { aiDetect: o.aiDetect } : {}) });
  const ids: Record<string, string> = {};
  for (const u of core.auth.users.list()) ids[u.username] = u.id;
  const api: AccountsCore = Object.assign(core, {
    ids,
    cookieFor(username: string) {
      const u = core.auth.users.byUsername(username);
      if (!u) throw new Error(`no user ${username}`);
      return `tc_session=${core.auth.sessions.create(u.id, { ip: "127.0.0.1" }).token}`;
    },
    async addUser(username: string, opts: { role?: "admin" | "user"; password?: string } = {}) {
      const u = core.auth.users.create({ username, passwordHash: await core.auth.passwords.hash(opts.password ?? PASSWORD), role: opts.role ?? "user", mustChangePassword: false });
      ids[username] = u.id;
      return u.id;
    },
    as(who: Who | string | null, path: string, init: RequestInit & { json?: unknown; noOrigin?: boolean } = {}) {
      const headers = new Headers(init.headers);
      if (who && who !== "anonymous" && !headers.has("cookie")) headers.set("cookie", api.cookieFor(who));
      const method = (init.method ?? (init.json !== undefined ? "POST" : "GET")).toUpperCase();
      if (method !== "GET" && method !== "HEAD" && !init.noOrigin && !headers.has("origin")) headers.set("origin", ORIGIN);
      let body = init.body;
      if (init.json !== undefined) { body = JSON.stringify(init.json); headers.set("content-type", "application/json"); }
      return core.app.request(path, { ...init, method, headers, body });
    },
  });
  return api;
}

/** Create users oscar, vic, carl, eve, alice, dan, mona (user role); `admin` exists from the bootstrap. */
export async function seedUsers(core: AccountsCore) {
  for (const name of ["oscar", "vic", "carl", "eve", "alice", "dan", "mona"]) await core.addUser(name);
}

export interface Fixture { mid: string; lid: string; iid: string; pid: string; vid: string; tid: string; sid: string; hash: string; assetPath: string; uid: string }

/** A project owned by alice with mona (manager), eve (editor), carl (commenter), vic (viewer), dan (editor, disabled later), one comment thread, one version, one asset. */
export async function seedProject(core: AccountsCore, name = "Fixture"): Promise<Fixture> {
  const owner = core.auth.users.byUsername("alice")!;
  const actor = { name: "Alice", icon: "fox", color: "#123456", userId: owner.id };
  const p = await core.store.createProject({ name, templateId: "blank", creator: actor, ownerId: owner.id });
  const roles: [string, MemberRole][] = [["mona", "manager"], ["eve", "editor"], ["carl", "commenter"], ["vic", "viewer"], ["dan", "editor"]];
  for (const [u, r] of roles) core.auth.access.setMember(p.id, core.ids[u]!, r, owner.id, Date.now());
  await core.store.writeText(p.id, "main.typ", "= Title\nHello fixture world\n", actor);
  const asset = await core.store.putAsset(p.id, "img/logo.png", new Uint8Array([137, 80, 78, 71, ...crypto.getRandomValues(new Uint8Array(16))]), "image/png", actor);
  const version = await core.store.createVersion(p.id, { label: "v1", author: actor });
  const thread = await core.store.createThread(p.id, { kind: "comment", file: "main.typ", from: 2, to: 7, text: "first" }, actor);
  await core.store.writeText(p.id, "agent.typ", "from an agent\n", { name: "Bot (agent)", icon: "robot", color: "#000000", kind: "agent" });
  const sid = (await core.store.listAgentSessions(p.id))[0]!.sessionId;
  const uid = await core.addUser(`tmp${crypto.randomUUID().slice(0, 8)}`); // a throwaway account for the admin-API cells of the matrix
  const link = core.auth.shares.create({ projectId: p.id, role: "viewer", label: "fixture link", requireAccount: false, allowClone: false, expiresAt: null, maxUses: null, createdBy: owner.id });
  const invite = core.auth.invites.create({ kind: "user", createdBy: core.ids.admin ?? null, expiresAt: Date.now() + 86_400_000, note: "fixture" });
  return { mid: thread.messages[0]!.id, lid: link.row.id, iid: invite.row.id, uid, pid: p.id, vid: version.id, tid: thread.id, sid, hash: asset.hash, assetPath: "img/logo.png" };
}

/** A share link on `projectId` (default: viewer, no expiry) and a guest session bound to it. Returns the cookie header value too. */
export function makeGuest(core: AccountsCore, projectId: string, role: "viewer" | "commenter" | "editor" = "viewer", opts: { name?: string; link?: Partial<{ requireAccount: boolean; allowClone: boolean; expiresAt: number | null; maxUses: number | null; label: string }> } = {}) {
  const l = core.auth.shares.create({ projectId, role, label: opts.link?.label ?? "__guest__", requireAccount: opts.link?.requireAccount ?? false, allowClone: opts.link?.allowClone ?? false, expiresAt: opts.link?.expiresAt ?? null, maxUses: opts.link?.maxUses ?? null, createdBy: null });
  const name = opts.name ?? "Gina Guest";
  const s = core.auth.sessions.createGuest(l.row.id, { name, icon: "fox", color: "#123456" }, { ip: "127.0.0.1" });
  return { link: l.row, token: l.token, linkId: l.row.id, name, cookie: `tc_session=${s.token}`, authorId: `g:${l.row.id}:${name}` };
}
