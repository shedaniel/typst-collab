import type { AdminLimitSettings, ClientIdentity, ProjectQuotaLevel, ProjectQuotaLevelName } from "@typst-collab/shared";
import { MAX_ASSET_BYTES } from "@typst-collab/shared";
import { AppError, DocTooLargeError, TooLargeError, FileLimitError, ProjectSizeError, QuotaError, RateLimitedError, UploadTooLargeError } from "../core/errors";
import { log } from "../core/log";
import type { UsageTracker } from "../core/usage";
import type { ZipLimits } from "../core/zip";
import type { AuthService } from "./service";
import type { LimitsConfig, Principal } from "./types";

const MIB = 1024 * 1024;
/** At 100 % of the owner's storage uploads / imports / clones / new projects are refused; text edits continue until 110 %. */
export const HARD_FACTOR = 1.1;
/** `quotaLevel: "warn"` starts here. */
export const WARN_RATIO = 0.8;

export type WriteOp =
  | { kind: "text"; projectId: string; growBytes: number; newFile?: boolean }
  | { kind: "asset"; projectId: string; bytes: number; newFile?: boolean }
  | { kind: "version"; projectId: string };

/** What the store asks before it changes a project. Implemented by `Limits`; absent (null) in tests of the bare store and in `none` mode. */
export interface WriteGuard {
  check(op: WriteOp, actor?: ClientIdentity | null): void;
  /** Largest asset the store accepts (`MAX_UPLOAD_MB`; the 100 MiB sanity cap in `none` mode). */
  maxUploadBytes(): number;
}

export type QuotaLevel = "ok" | "soft" | "hard";
export interface OwnerState { ownerId: string; usedBytes: number; limitBytes: number; level: QuotaLevel; projects: number; maxProjects: number; unlimited: boolean }

/** Who is asking: a principal, or the identity the store was given as actor. */
interface Who { userId?: string; isAdmin: boolean }

/**
 * Quotas, limits and connection caps in ONE place (docs/AUTH.md section 10). Every number is `0 = unlimited`; admin settings override the env
 * defaults; admins (as actor or as owner) are exempt in `accounts` mode; `none` mode enforces nothing but the pre-existing hard sanity caps.
 */
export class Limits {
  usage?: UsageTracker;
  private hits = new Map<string, { kind: string; ownerId: string | null; count: number }>();
  private stateCache = new Map<string, { at: number; state: OwnerState }>();
  private open = { ws: new Map<string, number>(), lsp: new Map<string, number>(), compile: new Map<string, number>() };
  private timer?: ReturnType<typeof setInterval>;

  constructor(private auth: AuthService) {}

  attach(usage: UsageTracker) { this.usage = usage; }
  enforced = () => this.auth.mode === "accounts";

  // ------------------------------------------------------------------ effective values

  private override(): Partial<AdminLimitSettings> { return this.auth.settings.get<Partial<AdminLimitSettings>>("limits") ?? {}; }
  /** Effective instance limits in MiB / counts (admin settings over env). */
  values(): AdminLimitSettings {
    const c: LimitsConfig = this.auth.config.limits;
    const o = this.override();
    return {
      defaultUserStorageMb: o.defaultUserStorageMb ?? c.defaultUserStorageMb, defaultUserMaxProjects: o.defaultUserMaxProjects ?? c.defaultUserMaxProjects,
      maxProjectMb: o.maxProjectMb ?? c.maxProjectMb, maxUploadMb: o.maxUploadMb ?? c.maxUploadMb, maxFilesPerProject: o.maxFilesPerProject ?? c.maxFilesPerProject,
      maxDocMb: o.maxDocMb ?? c.maxDocMb, maxCompilesPerUser: o.maxCompilesPerUser ?? c.maxCompilesPerUser, maxLspPerUser: o.maxLspPerUser ?? c.maxLspPerUser, maxWsPerIp: o.maxWsPerIp ?? c.maxWsPerIp,
    };
  }
  setOverrides(patch: Partial<AdminLimitSettings>) {
    this.auth.settings.set("limits", { ...this.override(), ...patch });
    this.stateCache.clear();
  }

  maxUploadBytes = () => (this.enforced() ? (this.values().maxUploadMb || 0) * MIB || Infinity : MAX_ASSET_BYTES);

  /** Storage and project limits of one account (`0` = unlimited): its own override, else the instance default. Admins are unlimited. */
  forUser(userId: string): { storageBytes: number; maxProjects: number; admin: boolean; overridden: { storage: boolean; projects: boolean } } {
    const u = this.auth.users.byId(userId);
    const v = this.values();
    const admin = u?.role === "admin";
    return {
      storageBytes: admin ? 0 : u?.storage_quota_bytes ?? v.defaultUserStorageMb * MIB,
      maxProjects: admin ? 0 : u?.max_projects ?? v.defaultUserMaxProjects,
      admin,
      overridden: { storage: u?.storage_quota_bytes != null, projects: u?.max_projects != null },
    };
  }

  ownerState(ownerId: string): OwnerState {
    const lim = this.forUser(ownerId);
    const { usedBytes, projects } = this.usage ? (this.usage.ensureOwner(ownerId), this.usage.ownerUsage(ownerId)) : { usedBytes: 0, projects: 0 };
    const level: QuotaLevel = lim.storageBytes === 0 ? "ok" : usedBytes >= lim.storageBytes * HARD_FACTOR ? "hard" : usedBytes >= lim.storageBytes ? "soft" : "ok";
    return { ownerId, usedBytes, limitBytes: lim.storageBytes, level, projects, maxProjects: lim.maxProjects, unlimited: lim.storageBytes === 0 };
  }

  /** Short-lived cache for per-message checks on websockets. */
  private ownerStateCached(ownerId: string): OwnerState {
    const hit = this.stateCache.get(ownerId);
    const now = this.auth.now();
    if (hit && now - hit.at < 2000) return hit.state;
    const state = this.ownerState(ownerId);
    this.stateCache.set(ownerId, { at: now, state });
    return state;
  }

  private whoOf(actor: ClientIdentity | null | undefined): Who {
    const u = actor?.userId ? this.auth.users.byId(actor.userId) : null;
    return { userId: u?.id, isAdmin: u?.role === "admin" && !u.disabled };
  }
  private whoOfPrincipal(p: Principal): Who { return { userId: p.userId, isAdmin: p.isAdmin }; }

  // ------------------------------------------------------------------ errors

  private mb = (n: number) => (n >= 10 * MIB ? `${Math.round(n / MIB)} MB` : `${(n / MIB).toFixed(1)} MB`);

  private quotaError(s: OwnerState, who: Who, level: "soft" | "hard", what: string): QuotaError {
    const owner = this.auth.users.byId(s.ownerId);
    const isOwner = who.userId === s.ownerId;
    const used = `${this.mb(s.usedBytes)} of ${this.mb(s.limitBytes)}`;
    const msg = isOwner
      ? `Your storage is full (${used}), so ${what} is not possible. Delete files, versions or projects${level === "hard" ? " (editing text is blocked until space is freed)" : ""}, or ask an administrator for more space.`
      : `The owner of this project${owner ? ` (${owner.display_name})` : ""} is out of storage space (${used}), so ${what} is not possible. Ask them to free some space${level === "hard" ? "; editing is blocked until they do" : ""}.`;
    this.noteHit("quota", s.ownerId);
    return new QuotaError(msg, { level, usedBytes: s.usedBytes, limitBytes: s.limitBytes, owner: owner ? { id: owner.id, displayName: owner.display_name } : null, isOwner });
  }

  // ------------------------------------------------------------------ checks

  /** Create project / import / clone. `bytes` and `fileCount` are what the new project would contain (when known). */
  assertCanCreateProject(p: Principal, u: { kind: "create" | "import" | "clone"; bytes?: number; fileCount?: number }): void {
    if (!this.enforced() || (p.kind !== "user" && p.kind !== "token") || !p.userId || p.isAdmin) return;
    const v = this.values();
    const s = this.ownerState(p.userId);
    const what = u.kind === "create" ? "creating a project" : u.kind === "import" ? "importing this archive" : "copying this project";
    if (s.maxProjects > 0 && s.projects >= s.maxProjects) {
      this.noteHit("project_count", p.userId);
      throw new QuotaError(`You can own at most ${s.maxProjects} projects. Delete one first or ask an administrator.`, { level: "soft", what: "projects", projects: s.projects, maxProjects: s.maxProjects, isOwner: true });
    }
    if (!s.unlimited && (s.usedBytes >= s.limitBytes || s.usedBytes + (u.bytes ?? 0) > s.limitBytes)) throw this.quotaError(s, this.whoOfPrincipal(p), "soft", what);
    if (v.maxProjectMb > 0 && (u.bytes ?? 0) > v.maxProjectMb * MIB) { this.noteHit("project_size", p.userId); throw new ProjectSizeError(`A project can be at most ${v.maxProjectMb} MB.`, { limitBytes: v.maxProjectMb * MIB }); }
    if (v.maxFilesPerProject > 0 && (u.fileCount ?? 0) > v.maxFilesPerProject) { this.noteHit("file_limit", p.userId); throw new FileLimitError(`A project can have at most ${v.maxFilesPerProject} files (text files and assets); this one has ${u.fileCount}.`, { limit: v.maxFilesPerProject, count: u.fileCount }); }
  }

  /** Store guard: called before text/asset/version changes of a project. */
  check(op: WriteOp, actor?: ClientIdentity | null): void {
    if (!this.enforced()) return;
    const who = this.whoOf(actor);
    if (who.isAdmin) return;
    const ownerId = this.auth.access.ownerOf(op.projectId);
    if (!ownerId) return;
    if (this.forUser(ownerId).admin) return;
    const v = this.values();
    const s = this.ownerState(ownerId);
    const pu = this.usage?.get(op.projectId);
    const fileCount = pu?.fileCount ?? 0;
    const checkFiles = (newFile: boolean | undefined) => {
      if (newFile && v.maxFilesPerProject > 0 && fileCount >= v.maxFilesPerProject) {
        this.noteHit("file_limit", ownerId);
        throw new FileLimitError(`This project already has ${fileCount} files; the limit is ${v.maxFilesPerProject} (text files and assets, folders and packages do not count). Delete files before adding new ones.`, { limit: v.maxFilesPerProject, count: fileCount });
      }
    };
    const checkProject = (grow: number) => {
      if (v.maxProjectMb > 0 && grow > 0 && (pu?.totalBytes ?? 0) + grow > v.maxProjectMb * MIB) {
        this.noteHit("project_size", ownerId);
        throw new ProjectSizeError(`This project would exceed the size limit of ${v.maxProjectMb} MB.`, { limitBytes: v.maxProjectMb * MIB, usedBytes: pu?.totalBytes ?? 0 });
      }
    };
    switch (op.kind) {
      case "text":
        checkFiles(op.newFile);
        if (op.growBytes > 0) {
          if (s.level === "hard") throw this.quotaError(s, who, "hard", "editing");
          checkProject(op.growBytes);
          if (v.maxDocMb > 0 && (pu?.textBytes ?? 0) + op.growBytes > v.maxDocMb * MIB) { this.noteHit("doc_size", ownerId); throw new DocTooLargeError(`The project's text would exceed ${v.maxDocMb} MB.`, { limitBytes: v.maxDocMb * MIB }); }
        }
        return;
      case "asset":
        if (op.bytes > this.maxUploadBytes()) throw new UploadTooLargeError(`Uploads are limited to ${this.mb(this.maxUploadBytes())}.`, { limitBytes: this.maxUploadBytes() });
        checkFiles(op.newFile);
        if (!s.unlimited && (s.usedBytes >= s.limitBytes || s.usedBytes + op.bytes > s.limitBytes)) throw this.quotaError(s, who, "soft", "uploading");
        checkProject(op.bytes);
        return;
      case "version":
        if (!s.unlimited && s.usedBytes >= s.limitBytes) throw this.quotaError(s, who, "soft", "saving a version");
        return;
    }
  }

  /**
   * Upload ceiling for one request: the smallest of the upload limit and what is left of the owner's storage / the project's size budget.
   * `error()` is the error to raise when the body exceeds `maxBytes` (it names the binding limit). Checked against `Content-Length` before
   * reading and again while streaming, so a lying header buys nothing.
   */
  uploadBudget(p: Principal, projectId: string | null, opts: { newFile?: boolean } = {}): { maxBytes: number; error: () => AppError } {
    const upload = this.maxUploadBytes();
    let best = { max: upload, make: (): AppError => new UploadTooLargeError(`Uploads are limited to ${this.mb(upload)}.`, { limitBytes: upload }) };
    if (!this.enforced()) return { maxBytes: best.max, error: () => new TooLargeError("Upload too large") }; // `none` mode: the old sanity cap and error
    if (p.isAdmin) return { maxBytes: best.max, error: best.make };
    const v = this.values();
    const ownerId = projectId ? this.auth.access.ownerOf(projectId) : p.userId;
    if (!ownerId || this.forUser(ownerId).admin) return { maxBytes: best.max, error: best.make };
    const who = this.whoOfPrincipal(p);
    if (projectId) this.check({ kind: "asset", projectId, bytes: 0, newFile: opts.newFile }, p.identity); // file limit and soft lock right away
    const s = this.ownerState(ownerId);
    if (!s.unlimited) { const left = Math.max(0, s.limitBytes - s.usedBytes); if (left < best.max) best = { max: left, make: () => this.quotaError(s, who, "soft", "uploading") }; }
    if (projectId && v.maxProjectMb > 0) {
      const used = this.usage?.get(projectId)?.totalBytes ?? 0;
      const left = Math.max(0, v.maxProjectMb * MIB - used);
      if (left < best.max) best = { max: left, make: () => new ProjectSizeError(`This project would exceed the size limit of ${v.maxProjectMb} MB.`, { limitBytes: v.maxProjectMb * MIB }) };
    }
    return { maxBytes: best.max, error: best.make };
  }

  /** The largest asset `actor` may still add to the project right now (no throwing; Infinity when nothing limits it). Used to cap URL downloads early. */
  maxBytesFor(projectId: string, actor?: ClientIdentity | null): number {
    let max = this.maxUploadBytes();
    if (!this.enforced() || this.whoOf(actor).isAdmin) return max;
    const ownerId = this.auth.access.ownerOf(projectId);
    if (!ownerId || this.forUser(ownerId).admin) return max;
    const s = this.ownerState(ownerId);
    if (!s.unlimited) max = Math.min(max, Math.max(0, s.limitBytes - s.usedBytes));
    const v = this.values();
    if (v.maxProjectMb > 0) max = Math.min(max, Math.max(0, v.maxProjectMb * MIB - (this.usage?.get(projectId)?.totalBytes ?? 0)));
    return max;
  }

  /** Limits for parsing a ZIP the caller imports as a NEW project of theirs (real decompressed bytes, entries, files, ratio). */
  zipLimits(p: Principal): Partial<ZipLimits> {
    if (!this.enforced()) return {};
    const v = this.values();
    const out: Partial<ZipLimits> = { maxAssetBytes: Math.min(this.maxUploadBytes(), Number.MAX_SAFE_INTEGER) };
    if (p.isAdmin || !p.userId) return out;
    out.maxFiles = v.maxFilesPerProject;
    out.tooManyFiles = () => { this.noteHit("file_limit", p.userId!); return new FileLimitError(`This archive has more than ${v.maxFilesPerProject} files (text files and assets); a project can have at most ${v.maxFilesPerProject}.`, { limit: v.maxFilesPerProject }); };
    const s = this.ownerState(p.userId);
    let max = out.maxTotalBytes ?? 512 * MIB;
    let make: () => Error = () => new TooLargeError("ZIP expands to too much data");
    if (!s.unlimited) { const left = Math.max(0, s.limitBytes - s.usedBytes); if (left < max) { max = left; make = () => this.quotaError(s, this.whoOfPrincipal(p), "soft", "importing this archive"); } }
    if (v.maxProjectMb > 0 && v.maxProjectMb * MIB < max) { max = v.maxProjectMb * MIB; make = () => new ProjectSizeError(`A project can be at most ${v.maxProjectMb} MB.`, { limitBytes: v.maxProjectMb * MIB }); }
    out.maxTotalBytes = max;
    out.totalExceeded = make;
    return out;
  }

  /** MAX_FILES_PER_PROJECT as it applies to this caller on this project (0 = not limited: admins, admin-owned projects, `none` mode). */
  fileLimitFor(projectId: string, p: Principal): number {
    if (!this.enforced() || p.isAdmin) return 0;
    const ownerId = this.auth.access.ownerOf(projectId);
    if (!ownerId || this.forUser(ownerId).admin) return 0;
    const limit = this.values().maxFilesPerProject;
    return limit;
  }

  /** The project owner's storage level for `GET /api/projects/:id/access`; numbers only for the owner and admins. null: nothing is limited. */
  quotaLevelFor(projectId: string, p: Principal): ProjectQuotaLevel | null {
    if (!this.enforced()) return null;
    const ownerId = this.auth.access.ownerOf(projectId);
    if (!ownerId) return null;
    const s = this.ownerState(ownerId);
    if (s.unlimited) return null;
    const ratio = s.usedBytes / s.limitBytes;
    const level: ProjectQuotaLevelName = s.level === "hard" ? "over" : s.level === "soft" ? "full" : ratio >= WARN_RATIO ? "warn" : "ok";
    const owner = this.auth.users.byId(ownerId);
    const numbers = p.isAdmin || p.userId === ownerId;
    return { level, ownerName: owner?.display_name ?? "the owner", ...(numbers ? { usedBytes: s.usedBytes, limitBytes: s.limitBytes } : {}) };
  }

  /** Websocket updates that ADD content (not pure deletions) are dropped while this returns a reason. */
  writeBlock(projectId: string, p: Principal): "quota-exceeded" | "doc-too-large" | "project-size-limit" | null {
    if (!this.enforced() || p.isAdmin) return null;
    const ownerId = this.auth.access.ownerOf(projectId);
    if (!ownerId || this.forUser(ownerId).admin) return null;
    const s = this.ownerStateCached(ownerId);
    if (s.level === "hard") { this.noteHit("quota", ownerId); return "quota-exceeded"; }
    const v = this.values();
    const pu = this.usage?.get(projectId);
    if (v.maxDocMb > 0 && (pu?.textBytes ?? 0) >= v.maxDocMb * MIB) { this.noteHit("doc_size", ownerId); return "doc-too-large"; }
    if (v.maxProjectMb > 0 && (pu?.totalBytes ?? 0) >= v.maxProjectMb * MIB) { this.noteHit("project_size", ownerId); return "project-size-limit"; }
    return null;
  }

  // ------------------------------------------------------------------ connection caps (websocket per IP, LSP / compiles per user)

  /**
   * Take a slot of `kind` for `key` (client IP for `ws`, user or guest session for `lsp` / `compile`); returns the release function, or null
   * when the cap is reached. `0` = unlimited; `none` mode never limits.
   */
  acquire(kind: "ws" | "lsp" | "compile", key: string | undefined): (() => void) | null {
    const noop = () => {};
    if (!this.enforced() || !key) return noop;
    const v = this.values();
    const cap = kind === "ws" ? v.maxWsPerIp : kind === "lsp" ? v.maxLspPerUser : v.maxCompilesPerUser;
    const m = this.open[kind];
    const n = m.get(key) ?? 0;
    if (cap > 0 && n >= cap) { this.noteHit(`${kind}_cap`, null); return null; }
    m.set(key, n + 1);
    let released = false;
    return () => { if (released) return; released = true; const x = (m.get(key) ?? 1) - 1; if (x <= 0) m.delete(key); else m.set(key, x); };
  }

  /** The 429 for a refused slot (message names the cap; `Retry-After` is set by the error handler). */
  capError(kind: "ws" | "lsp" | "compile"): RateLimitedError {
    const v = this.values();
    return kind === "ws" ? new RateLimitedError(`Too many open connections from your address (limit ${v.maxWsPerIp}). Close other tabs or wait a moment.`, 5, "too_many_connections", { limit: v.maxWsPerIp })
      : kind === "lsp" ? new RateLimitedError(`Too many language-server sessions open for your account (limit ${v.maxLspPerUser}). Close other editor tabs.`, 5, "too_many_lsp", { limit: v.maxLspPerUser })
      : new RateLimitedError(`You already have ${v.maxCompilesPerUser} compiles running (limit). Wait for one to finish.`, 2, "too_many_compiles", { limit: v.maxCompilesPerUser });
  }

  /** The key a principal is counted under for per-user caps. */
  userKey(p: Principal): string | undefined { return p.isAdmin ? undefined : p.userId ?? (p.sessionKey ? `g:${p.sessionKey}` : undefined); } // admins are exempt
  /** The key a principal is rate limited under. */
  rateKey(p: Principal): string { return p.tokenId ? `t:${p.tokenId}` : p.userId ? `u:${p.userId}` : p.sessionKey ? `g:${p.sessionKey}` : `ip:${p.ip ?? "unknown"}`; }

  // ------------------------------------------------------------------ aggregated "limit hit" audit

  noteHit(kind: string, ownerId: string | null) {
    const k = `${kind}:${ownerId ?? ""}`;
    const e = this.hits.get(k);
    if (e) e.count++;
    else this.hits.set(k, { kind, ownerId, count: 1 });
  }

  /** Write the aggregated hits to the audit log (one entry per flush). */
  flushHits() {
    if (!this.hits.size) return;
    const list = [...this.hits.values()];
    this.hits.clear();
    try { this.auth.audit.log({ kind: "limit_hits", detail: { hits: list.map((h) => ({ kind: h.kind, owner: h.ownerId, count: h.count })) } }); } catch (e) { log.warn("limit-hit audit failed", { error: e }); }
  }

  start(everyMs = 5 * 60_000): () => void {
    this.timer = setInterval(() => this.flushHits(), everyMs);
    this.timer.unref?.();
    return () => { clearInterval(this.timer); this.flushHits(); };
  }
}

/**
 * THE hook for project creation (create, ZIP import, clone): throws a 413 `quota_exceeded` / `file_limit` / `project_size_limit` error when
 * the caller may not add a project of this size. `bytes`/`fileCount` are what the new project would contain, when known up front.
 */
export function assertCanCreateProject(auth: AuthService, principal: Principal, usage: { kind: "create" | "import" | "clone"; bytes?: number; fileCount?: number }): void {
  auth.limits.assertCanCreateProject(principal, usage);
}
