import type { AppContext, CompileService, ProjectStore } from "../context";
import { AppError, NotFoundError } from "../core/errors";
import type { AuthService } from "./service";
import type { Action, Principal } from "./types";

/**
 * Every ProjectStore method and the permission it needs. `Record<keyof ProjectStore, ...>` makes this exhaustive at compile time:
 * adding a store method without classifying it here does not build.
 *  - project actions: first argument is the project id;  list: results are filtered;  create: owner = the principal;  open: no project involved.
 */
type StoreRule = Action | "list" | "open";
const read: Action = "project:read", comment: Action = "project:comment", edit: Action = "project:edit", manage: Action = "project:manage";

export const STORE_RULES: Record<keyof ProjectStore, StoreRule> = {
  listProjects: "list", getProject: read, createProject: "project:create", renameProject: manage, deleteProject: "project:delete", listTemplates: "open",
  tree: read, readText: read, writeText: edit, editText: edit, createDir: edit, move: edit, remove: edit, setMainFile: manage, readAll: read,
  putAsset: edit, getAsset: read, missingAssets: read, getAssetBytes: read,
  listVersions: read, getVersion: read, createVersion: edit, restoreVersion: edit,
  acquireWorkspace: read, subscribe: read, announcePresence: comment,
  listThreads: read, createThread: comment, replyThread: comment, resolveThread: comment, acceptSuggestion: edit, rejectSuggestion: edit, reanchorThread: edit,
  replaceLines: edit, insertText: edit, moveLines: edit,
  listActivity: read, subscribeActivity: read, listAgentSessions: read, listAgentChanges: read, undoAgentChanges: edit,
};

/** A view of the store restricted to what `principal` may do (used for MCP, where tools address projects by id or name). */
export function scopedStore(auth: AuthService, principal: Principal, store: ProjectStore): ProjectStore {
  const out: Record<string, unknown> = {};
  for (const [name, rule] of Object.entries(STORE_RULES) as [keyof ProjectStore, StoreRule][]) {
    const fn = store[name] as ((...a: unknown[]) => unknown) | undefined;
    if (typeof fn !== "function") continue;
    out[name] = (...args: unknown[]) => {
      if (rule === "open") return fn.apply(store, args);
      if (rule === "list") {
        auth.require(principal, "authenticated");
        return (fn.apply(store, args) as Promise<{ id: string }[]>).then((all) => {
          const roles = auth.access.accessible(principal);
          return all.filter((p) => roles.has(p.id));
        });
      }
      if (rule === "project:create") {
        auth.require(principal, "project:create");
        auth.limits.assertCanCreateProject(principal, { kind: "create" });
        const input = args[0] as Record<string, unknown>;
        return fn.apply(store, [{ ...input, ownerId: principal.userId ?? null }, ...args.slice(1)]);
      }
      const projectId = args[0] as string;
      auth.require(principal, rule, projectId);
      if (name === "resolveThread" && auth.roleOf(principal, projectId)?.role === "commenter") return commenterResolve(principal, store, fn, args);
      return fn.apply(store, args);
    };
  }
  return out as unknown as ProjectStore;
}

/** Commenters resolve (and reopen) only threads they started. */
async function commenterResolve(principal: Principal, store: ProjectStore, fn: (...a: unknown[]) => unknown, args: unknown[]) {
  const [projectId, threadId, , actor] = args as [string, string, boolean, { userId?: string; authorId?: string }];
  const t = (await store.listThreads(projectId, { includeResolved: true })).find((x) => x.id === threadId);
  if (!t) throw new NotFoundError("Thread not found");
  if (!(t.author.authorId && actor?.authorId ? t.author.authorId === actor.authorId : !!t.author.userId && t.author.userId === (actor?.userId ?? principal.userId))) throw new AppError(403, "forbidden", "You can only resolve threads you started.");
  return fn.apply(store, args);
}

export function scopedCompile(auth: AuthService, principal: Principal, compile: CompileService): CompileService {
  /** MCP compiles count against MAX_COMPILES_PER_USER like the REST ones. */
  const slot = async <T>(projectId: string, run: () => Promise<T>): Promise<T> => {
    auth.require(principal, "project:read", projectId);
    const release = auth.limits.acquire("compile", auth.limits.userKey(principal));
    if (!release) throw auth.limits.capError("compile");
    try { return await run(); } finally { release(); }
  };
  return {
    compile: (projectId, opts) => slot(projectId, () => compile.compile(projectId, opts)),
    check: (projectId, main, signal) => slot(projectId, () => compile.check(projectId, main, signal)),
    documentIndex: (projectId, main) => slot(projectId, () => compile.documentIndex(projectId, main)),
    exportCapabilities: () => compile.exportCapabilities(),
  };
}

/** The AppContext an MCP request must use in `accounts` mode. */
export function scopedContext(ctx: AppContext, auth: AuthService, principal: Principal): AppContext {
  return { ...ctx, store: scopedStore(auth, principal, ctx.store), compile: scopedCompile(auth, principal, ctx.compile) };
}
