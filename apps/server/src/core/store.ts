import type { Database } from "bun:sqlite";
import { customAlphabet } from "nanoid";
import * as Y from "yjs";
import { randomBytes } from "node:crypto";
import { Settings } from "../auth/settings";
import {
  DEFAULT_MAIN_FILE, MAX_ASSET_BYTES, MAX_TEXT_BYTES, TEXT_EXTENSIONS, getAssets, getDirs, getFiles, getMainFile, getMeta, getThreads,
  guessMime, isTextPath, isTypstPath, normalizePath, readThread, resolveAnchor,
  createThread as createThreadIn, addThreadMessage, editThreadMessage as editThreadMessageIn, deleteThread as deleteThreadIn, setThreadResolved, acceptSuggestion as acceptSuggestionIn, captureThreadRanges, retargetThreads,
  isAnchorLost, setThreadAnchor, revertChanges,
  type AgentChange, type AgentSessionSummary,
  type ActivityEvent, type AssetMeta, type ClientIdentity, type CommentThread, type ProjectSummary, type SuggestionPayload, type TemplateSummary,
  type ThreadKind, type TreeEntry, type Version, type VersionSummary,
} from "@typst-collab/shared";
import type { WriteGuard } from "../auth/limits";
import { UsageTracker } from "./usage";
import { AgentChangesRepo, diffSnapshots, publicChange } from "./agent-changes";
import type { AgentUndoResult, AppConfig, ChangeEvent, LineEditResult, LinePosition, MoveLinesResult, ProjectStore, TextEdit, ThreadInfo, WorkspaceLease } from "../context";
import { checkRange, contentSpan, lineInsertion, lineStarts, removalSpan, resolveInsertOffset, resolveLine } from "./lines";
import { ActivityLog } from "./activity";
import { observeActivity } from "./activity-observer";
import type { BlobStore } from "./blobstore";
import { DocManager, type DocManagerOptions, type LoadedDoc } from "./docs";
import { applyDiff } from "./diff";
import { ConflictError, EditError, NotFoundError, TooLargeError, ValidationError } from "./errors";
import { log } from "./log";
import { ProjectsRepo } from "./repo";
import { loadTemplates, type Template } from "./templates";
import { VersionsRepo, snapshotHash, type Snapshot } from "./versions";
import { WorkspaceManager } from "./workspace";

const newProjectId = customAlphabet("abcdefghijklmnopqrstuvwxyz0123456789", 10);
const AUTO_SNAPSHOT_MS = 5 * 60_000;
/** Server secret for the workspace directory names (generated once, kept in `settings`; the workspaces themselves are rebuilt at every start). */
function workspaceSecret(db: Database): Buffer {
  const settings = new Settings(db);
  const have = settings.get<string>("workspace_dir_secret");
  if (typeof have === "string" && have.length >= 40) return Buffer.from(have, "base64");
  const fresh = randomBytes(32);
  settings.set("workspace_dir_secret", fresh.toString("base64"));
  return fresh;
}

const GC_EVERY_MS = 6 * 3_600_000;
const GC_MIN_AGE_MS = 3_600_000;
/** Versions younger than this cannot be deleted; agent-session baselines are protected for a week. */
const VERSION_MIN_AGE_MS = 60_000;
const AGENT_BASELINE_PROTECT_MS = 7 * 86_400_000;
const BLOB_INDEX_TTL_MS = 10_000;
const blobKey = (projectId: string, hash: string) => `projects/${projectId}/blobs/${hash}`;
const utf8 = (s: string) => Buffer.byteLength(s);
/** An agent's writes belong to one session while the gaps between them stay below this. */
export const AGENT_SESSION_IDLE_MS = 10 * 60_000;
const MAX_COMMENT_CHARS = 10_000;
const lineAt = (text: string, index: number) => { let n = 1; for (let i = text.indexOf("\n"); i !== -1 && i < index; i = text.indexOf("\n", i + 1)) n++; return n; };

export interface StoreOptions {
  config: Pick<AppConfig, "dataDir">;
  db: Database;
  blobs: BlobStore;
  templates?: Map<string, Template>;
  docs?: DocManagerOptions;
  workspace?: { debounceMs?: number; lingerMs?: number };
  /** Disable the background auto-snapshot timer (tests). */
  tickMs?: number;
  /** Quota / limit checks before text, asset and version changes (`accounts` mode). */
  guard?: WriteGuard;
  /** Maintain `project_usage` (`accounts` mode). */
  trackUsage?: boolean;
}

function cleanName(name: unknown): string {
  // eslint-disable-next-line no-control-regex
  const n = typeof name === "string" ? name.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim() : "";
  if (!n) throw new ValidationError("Project name must not be empty");
  if (n.length > 120) throw new ValidationError("Project name is too long (max 120 characters)");
  return n;
}

const fmtSize = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const parents = (p: string) => { const out: string[] = []; for (let i = p.indexOf("/"); i > 0; i = p.indexOf("/", i + 1)) out.push(p.slice(0, i)); return out; };

type Kind = "file" | "asset" | "dir";

export class ProjectStoreImpl implements ProjectStore {
  readonly repo: ProjectsRepo;
  readonly docs: DocManager;
  readonly versions: VersionsRepo;
  readonly workspaces: WorkspaceManager;
  readonly activity: ActivityLog;
  /** Projects whose writes are not recorded individually (bulk import). */
  private muted = new Map<string, number>();
  /** projectId \0 agent name -> time of the agent's last write. */
  private agentLast = new Map<string, number>();
  /** projectId \0 agent name -> current session id (its baseline version id). */
  private agentSession = new Map<string, string>();
  readonly agentChanges: AgentChangesRepo;
  readonly usage: UsageTracker;
  private guard?: WriteGuard;
  private templates: Map<string, Template>;
  private blobs: BlobStore;
  private lastGc = new Map<string, number>();
  private blobIndex = new Map<string, { keys?: Set<string>; at: number; pending?: Promise<Set<string> | null> }>();
  private lastIndexWarn = 0;
  private tick?: ReturnType<typeof setInterval>;

  constructor(o: StoreOptions) {
    this.blobs = o.blobs;
    this.repo = new ProjectsRepo(o.db);
    this.versions = new VersionsRepo(o.db);
    this.templates = o.templates ?? loadTemplates();
    this.activity = new ActivityLog(o.db);
    this.activity.prune();
    this.agentChanges = new AgentChangesRepo(o.db);
    this.agentChanges.prune();
    this.guard = o.guard;
    this.docs = new DocManager(o.db, this.repo, {
      ...o.docs,
      onMeta: (l) => { if (o.trackUsage) this.usage.refresh(l); },
      beforeEvict: (l) => this.beforeEvict(l),
      onLoad: (l) => observeActivity(l, this.docs, this.activity, (id) => this.muted.has(id)),
    });
    this.usage = new UsageTracker(o.db, this.docs, this.versions);
    if (!o.trackUsage) this.versions.onChange = undefined; // `none` mode: no accounting
    this.workspaces = new WorkspaceManager(`${o.config.dataDir}/workspaces`, this.docs, this.blobs, o.workspace, workspaceSecret(o.db));
    if (o.tickMs !== 0) {
      let ticks = 0;
      this.tick = setInterval(() => {
        for (const l of this.docs.loaded()) this.autoSnapshot(l);
        if (++ticks % 60 === 0) this.activity.prune();
      }, o.tickMs ?? 60_000);
      this.tick.unref?.();
    }
  }

  /** Flush Yjs state, stop timers and workspaces (graceful shutdown). */
  close() {
    clearInterval(this.tick);
    this.workspaces.closeAll();
    this.docs.shutdown();
    this.activity.close();
  }

  // ---------------------------------------------------------------- helpers

  private with<T>(id: string, fn: (l: LoadedDoc) => T): T {
    const l = this.docs.acquire(id);
    try { return fn(l); } finally { this.docs.release(l); }
  }
  private async withAsync<T>(id: string, fn: (l: LoadedDoc) => Promise<T>): Promise<T> {
    const l = this.docs.acquire(id);
    try { return await fn(l); } finally { this.docs.release(l); }
  }
  private write<T>(id: string, actor: ClientIdentity | undefined, fn: (l: LoadedDoc) => T): T {
    return this.with(id, (l) => this.agentWrite(l, actor, () => this.docs.transact(l, "server", actor, () => fn(l))));
  }

  /**
   * Run a (synchronous) content write. When `actor` is an agent without an active session on the project, first store a
   * `kind: "agent"` baseline version of the state BEFORE the write and an "agent-session" activity event. Everything from
   * the session check to the write is synchronous, so concurrent writes of the same agent cannot create two baselines.
   * If the write throws, the baseline is discarded again.
   */
  private agentWrite<T>(l: LoadedDoc, actor: ClientIdentity | null | undefined, fn: () => T): T {
    if (actor?.kind !== "agent") return fn();
    const key = `${l.id}\0${actor.authorId ?? actor.name}`;
    const now = Date.now();
    const last = this.agentLast.get(key) ?? this.activity.lastAt(l.id, actor);
    const before = this.snapshot(l);
    let sessionId = now - last < AGENT_SESSION_IDLE_MS ? (this.agentSession.get(key) ?? this.versions.latestAgentBaseline(l.id, actor.authorId ?? actor.name)) : null;
    let baseline: { version: VersionSummary; event: ActivityEvent } | null = null;
    if (!sessionId) {
      const version = this.versions.insert(l.id, { kind: "agent", label: `Before ${actor.name}`, author: actor, snapshot: before }, now);
      const event = this.activity.record({ projectId: l.id, kind: "agent-session", actor, versionId: version.id, detail: "started an agent session", at: now }, { silent: true });
      baseline = { version, event };
      sessionId = version.id;
    }
    const prev = this.agentLast.get(key), prevSession = this.agentSession.get(key);
    this.agentLast.set(key, now);
    this.agentSession.set(key, sessionId);
    let out: T;
    try {
      out = fn();
    } catch (e) {
      if (baseline) {
        this.versions.remove(l.id, baseline.version.id);
        this.activity.discard(baseline.event.id);
        if (prev === undefined) this.agentLast.delete(key); else this.agentLast.set(key, prev);
        if (prevSession === undefined) this.agentSession.delete(key); else this.agentSession.set(key, prevSession);
      }
      throw e;
    }
    if (baseline) this.activity.emit(baseline.event);
    // Record exactly what this operation changed (synchronous: no concurrent human edit can be part of it).
    try {
      const drafts = diffSnapshots(before, this.snapshot(l));
      if (drafts.length) {
        const rows = this.agentChanges.insert(l.id, sessionId, actor, now, drafts);
        for (const c of rows) {
          this.activity.emit({ id: `ac${c.id}`, projectId: l.id, at: now, kind: "agent-change", actor, path: c.path, versionId: sessionId, detail: `${c.kind} ${c.fromPath ? `${c.fromPath} → ` : ""}${c.path}` });
        }
      }
    } catch (e) {
      log.error("recording agent change failed", { project: l.id, error: e });
    }
    return out;
  }

  /** Run `fn` without recording per-file activity for the project (bulk import). */
  async withoutActivity<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
    this.muted.set(projectId, (this.muted.get(projectId) ?? 0) + 1);
    try { return await fn(); } finally {
      const n = (this.muted.get(projectId) ?? 1) - 1;
      if (n <= 0) this.muted.delete(projectId); else this.muted.set(projectId, n);
    }
  }

  private recordActivity(projectId: string, e: Omit<Parameters<ActivityLog["record"]>[0], "projectId">) {
    if (!this.muted.has(projectId)) this.activity.record({ projectId, ...e });
  }

  private kindAt(l: LoadedDoc, p: string): Kind | null {
    if (getFiles(l.doc).has(p)) return "file";
    if (getAssets(l.doc).has(p)) return "asset";
    const pre = p + "/";
    if (getDirs(l.doc).has(p)) return "dir";
    for (const m of [getFiles(l.doc), getAssets(l.doc), getDirs(l.doc)]) for (const k of m.keys()) if (k.startsWith(pre)) return "dir";
    return null;
  }

  /** Throws unless a new entry may be created at `p` (nothing there, no file among its ancestors). */
  private assertFree(l: LoadedDoc, p: string) {
    const existing = this.kindAt(l, p);
    if (existing) throw new ConflictError(`"${p}" already exists as a ${existing === "dir" ? "directory" : existing}`);
    for (const a of parents(p)) {
      const k = getFiles(l.doc).has(a) || getAssets(l.doc).has(a);
      if (k) throw new ConflictError(`"${a}" is a file, so "${p}" cannot be created inside it`);
    }
  }

  private under(l: LoadedDoc, dir: string) {
    const pre = dir + "/";
    const pick = (m: { keys(): IterableIterator<string> }) => [...m.keys()].filter((k) => k.startsWith(pre));
    return { files: pick(getFiles(l.doc)), assets: pick(getAssets(l.doc)), dirs: pick(getDirs(l.doc)) };
  }

  private snapshot(l: LoadedDoc): Snapshot {
    const files: Record<string, string> = {};
    for (const [p, t] of getFiles(l.doc)) if (t instanceof Y.Text) files[p] = t.toString();
    return { files, assets: Object.fromEntries(getAssets(l.doc)), mainFile: getMainFile(l.doc) };
  }

  // --------------------------------------------------------------- projects

  async listProjects() {
    this.docs.flushMeta();
    return this.repo.list();
  }

  async getProject(id: string) {
    this.docs.flushMeta();
    return this.repo.get(id);
  }

  async createProject(input: { name: string; templateId?: string; creator?: ClientIdentity; ownerId?: string | null }): Promise<ProjectSummary> {
    const name = cleanName(input.name);
    const tpl = this.templates.get(input.templateId || "blank");
    if (!tpl) throw new ValidationError(`Unknown template "${input.templateId}"`);
    const id = newProjectId();
    const now = Date.now();
    this.repo.insert({ id, name, createdAt: now, updatedAt: now, mainFile: tpl.mainFile, fileCount: Object.keys(tpl.files).length, lastEditor: input.creator ?? null }, input.ownerId ?? null);
    this.with(id, (l) => this.docs.transact(l, "server", input.creator, () => {
      const files = getFiles(l.doc);
      for (const [p, content] of Object.entries(tpl.files)) files.set(p, new Y.Text(content));
      getMeta(l.doc).set("mainFile", tpl.mainFile);
      getMeta(l.doc).set("name", name);
    }, { serverClient: true })); // template text stays "Server" even when an agent creates the project
    this.docs.flushMeta();
    this.activity.record({ projectId: id, kind: "create", actor: input.creator ?? null, detail: `created the project${input.templateId && input.templateId !== "blank" ? ` from template “${tpl.summary.name}”` : ""}`, at: now });
    return this.repo.get(id)!;
  }

  /**
   * "Copy to my account": a new project with the current files, assets (re-uploaded under the new project's content-addressed keys, so
   * blob GC of either project stays independent), empty directories and main file. Versions, comments, authorship, activity and agent
   * logs are NOT copied. Assets whose blob is missing in storage are skipped and reported.
   */
  async cloneProject(sourceId: string, input: { name: string; ownerId?: string | null; creator?: ClientIdentity }): Promise<{ project: ProjectSummary; skipped: string[] }> {
    this.requireProject(sourceId);
    const all = await this.readAll(sourceId);
    const dirs = (await this.tree(sourceId)).filter((e) => e.type === "dir").map((e) => e.path);
    const project = await this.createProject({ name: input.name, templateId: "blank", creator: input.creator, ownerId: input.ownerId });
    const skipped: string[] = [];
    try {
      await this.withoutActivity(project.id, async () => {
        for (const [path, text] of Object.entries(all.files)) await this.writeText(project.id, path, text, input.creator);
        if (!(project.mainFile in all.files)) await this.remove(project.id, project.mainFile, input.creator); // the blank template's main.typ
        for (const d of dirs) await this.createDir(project.id, d).catch(() => {});
        const assets = Object.entries(all.assets);
        for (let i = 0; i < assets.length; i += 4) {
          await Promise.all(assets.slice(i, i + 4).map(async ([path, meta]) => {
            const bytes = await this.getAssetBytes(sourceId, path);
            if (!bytes) { skipped.push(path); return; }
            await this.putAsset(project.id, path, bytes, meta.mime, input.creator);
          }));
        }
      });
      if (all.mainFile in all.files) await this.setMainFile(project.id, all.mainFile);
    } catch (e) {
      await this.deleteProject(project.id).catch(() => {});
      throw e;
    }
    return { project: (await this.getProject(project.id))!, skipped };
  }

  async renameProject(id: string, name: string) {
    const clean = cleanName(name);
    if (!this.repo.exists(id)) throw new NotFoundError(`Project ${id} not found`);
    this.repo.rename(id, clean);
    this.write(id, undefined, (l) => { getMeta(l.doc).set("name", clean); });
    this.docs.flushMeta();
    return this.repo.get(id)!;
  }

  async deleteProject(id: string) {
    if (!this.repo.exists(id)) throw new NotFoundError(`Project ${id} not found`);
    this.workspaces.closeProject(id);
    this.docs.destroy(id);
    this.repo.delete(id);
    this.activity.deleteProject(id);
    for (const k of [...this.agentLast.keys()]) if (k.startsWith(`${id}\0`)) this.agentLast.delete(k);
    for (const k of [...this.agentSession.keys()]) if (k.startsWith(`${id}\0`)) this.agentSession.delete(k);
    this.lastGc.delete(id);
    this.blobIndex.delete(id);
    try {
      await this.blobs.delete((await this.blobs.list(`projects/${id}/`)).map((b) => b.key));
    } catch (e) {
      log.warn("failed to delete project blobs", { project: id, error: e });
    }
  }

  listTemplates(): TemplateSummary[] {
    return [...this.templates.values()].map((t) => t.summary);
  }

  // ------------------------------------------------------------------ files

  /** Hashes of the project's blobs that exist in storage (one cached S3 listing); null when storage cannot be reached. */
  private presentBlobs(projectId: string): Promise<Set<string> | null> {
    let e = this.blobIndex.get(projectId);
    if (!e) this.blobIndex.set(projectId, (e = { at: 0 }));
    if (e.keys && Date.now() - e.at < BLOB_INDEX_TTL_MS) return Promise.resolve(e.keys);
    const entry = e;
    return (entry.pending ??= (async () => {
      try {
        const prefix = blobKey(projectId, "");
        entry.keys = new Set((await this.blobs.list(prefix)).map((b) => b.key.slice(prefix.length)));
        entry.at = Date.now();
        return entry.keys;
      } catch (err) {
        if (Date.now() - this.lastIndexWarn > 60_000) { this.lastIndexWarn = Date.now(); log.warn("could not list project blobs", { project: projectId, error: err }); }
        return null;
      } finally {
        entry.pending = undefined;
      }
    })());
  }

  async missingAssets(projectId: string): Promise<string[]> {
    const assets = this.with(projectId, (l) => [...getAssets(l.doc)].map(([path, m]) => [path, m.hash] as const));
    if (!assets.length) return [];
    const present = await this.presentBlobs(projectId);
    return present ? assets.filter(([, hash]) => !present.has(hash)).map(([path]) => path) : [];
  }

  async tree(projectId: string): Promise<TreeEntry[]> {
    const missing = new Set(await this.missingAssets(projectId));
    return this.with(projectId, (l) => {
      const out = new Map<string, TreeEntry>();
      const addDirs = (p: string) => { for (const d of parents(p)) out.set(d, { path: d, type: "dir" }); };
      for (const [path, t] of getFiles(l.doc)) {
        if (!(t instanceof Y.Text)) continue;
        addDirs(path);
        out.set(path, { path, type: "file", size: utf8(t.toString()), mime: guessMime(path) });
      }
      for (const [path, m] of getAssets(l.doc)) { addDirs(path); out.set(path, { path, type: "asset", size: m.size, mime: m.mime, updatedAt: m.updatedAt, ...(missing.has(path) ? { missing: true } : {}) }); }
      for (const path of getDirs(l.doc).keys()) { addDirs(path); if (!out.has(path)) out.set(path, { path, type: "dir" }); }
      return [...out.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
    });
  }

  async readText(projectId: string, path: string) {
    const p = normalizePath(path);
    return this.with(projectId, (l) => {
      const t = getFiles(l.doc).get(p);
      if (t instanceof Y.Text) return t.toString();
      if (getAssets(l.doc).has(p)) throw new ValidationError(`"${p}" is a binary asset, not a text file`);
      return null;
    });
  }

  async writeText(projectId: string, path: string, content: string, actor?: ClientIdentity) {
    const p = this.textPath(path);
    if (utf8(content) > MAX_TEXT_BYTES) throw new TooLargeError(`Text files are limited to ${MAX_TEXT_BYTES / 1024 / 1024} MiB; upload large data as an asset`);
    const created = this.write(projectId, actor, (l) => {
      const files = getFiles(l.doc);
      const existing = files.get(p);
      if (existing instanceof Y.Text) { this.guardText(projectId, utf8(content) - utf8(existing.toString()), false, actor); applyDiff(existing, content); return false; }
      this.assertFree(l, p);
      this.guardText(projectId, utf8(content), true, actor);
      files.set(p, new Y.Text(content));
      return true;
    });
    if (created) this.recordActivity(projectId, { kind: "create", actor, path: p });
  }

  /** Quota / limit check before text grows or a text file is added (no-op without a guard: bare store, `none` mode). */
  private guardText(projectId: string, growBytes: number, newFile: boolean, actor?: ClientIdentity | null) {
    this.guard?.check({ kind: "text", projectId, growBytes, newFile }, actor);
  }

  private textPath(path: string): string {
    const p = normalizePath(path);
    if (!isTextPath(p)) {
      throw new ValidationError(`"${p}" does not have a text file extension (${[...TEXT_EXTENSIONS].join(", ")}); upload it as an asset instead`);
    }
    return p;
  }

  async editText(projectId: string, path: string, edits: TextEdit[], actor?: ClientIdentity) {
    const p = normalizePath(path);
    if (!edits.length) throw new ValidationError("No edits given");
    return this.write(projectId, actor, (l) => {
      const t = getFiles(l.doc).get(p);
      if (!(t instanceof Y.Text)) throw new NotFoundError(`Text file "${p}" not found`);
      let text = t.toString();
      edits.forEach((e, i) => {
        const label = edits.length > 1 ? `edit #${i + 1}: ` : "";
        if (!e.oldText) throw new EditError(`${label}oldText must not be empty`);
        const count = text.split(e.oldText).length - 1;
        if (count === 0) throw new EditError(`${label}oldText not found in ${p}. It must match the file exactly, including whitespace`);
        if (count > 1 && !e.replaceAll) throw new EditError(`${label}oldText occurs ${count} times in ${p}; add surrounding context to make it unique or set replaceAll`);
        text = text.split(e.oldText).join(e.newText);
      });
      if (utf8(text) > MAX_TEXT_BYTES) throw new TooLargeError("Resulting file would exceed the text size limit");
      this.guardText(projectId, utf8(text) - utf8(t.toString()), false, actor);
      applyDiff(t, text);
      return text;
    });
  }

  async createDir(projectId: string, path: string) {
    const p = normalizePath(path);
    this.write(projectId, undefined, (l) => {
      const k = this.kindAt(l, p);
      if (k === "dir") { return; }
      this.assertFree(l, p);
      getDirs(l.doc).set(p, true);
    });
  }

  async move(projectId: string, from: string, to: string, actor?: ClientIdentity) {
    const f = normalizePath(from), t = normalizePath(to);
    if (f === t) return;
    const moved = this.write(projectId, actor, (l) => {
      const kind = this.kindAt(l, f);
      if (!kind) throw new NotFoundError(`"${f}" not found`);
      if (kind === "dir" && t.startsWith(f + "/")) throw new ValidationError("Cannot move a directory into itself");
      this.assertFree(l, t);
      if (kind !== "dir" && isTextPath(f) !== isTextPath(t)) {
        throw new ValidationError(isTextPath(f) ? `Text files must keep a text extension ("${t}" would make it an asset)` : `Assets cannot get a text extension ("${t}")`);
      }
      const files = getFiles(l.doc), assets = getAssets(l.doc), dirs = getDirs(l.doc);
      const pairs: { map: "files" | "assets" | "dirs"; from: string; to: string }[] = [];
      if (kind === "dir") {
        const u = this.under(l, f);
        for (const [map, keys] of [["files", u.files], ["assets", u.assets], ["dirs", u.dirs]] as const) for (const k of keys) pairs.push({ map, from: k, to: t + k.slice(f.length) });
        if (dirs.has(f)) pairs.push({ map: "dirs", from: f, to: t });
      } else {
        pairs.push({ map: kind === "file" ? "files" : "assets", from: f, to: t });
      }
      for (const pr of pairs) normalizePath(pr.to); // validate lengths before mutating
      const textMoves = new Map(pairs.filter((p) => p.map === "files").map((p) => [p.from, p.to]));
      const threadRanges = captureThreadRanges(l.doc, textMoves.keys()); // comment anchors follow the file (see collab.ts)
      for (const pr of pairs) {
        if (pr.map === "files") {
          const src = files.get(pr.from);
          const text = src instanceof Y.Text ? src.toString() : ""; // read before delete: a deleted type reads as empty
          files.delete(pr.from);
          files.set(pr.to, new Y.Text(text));
        } else if (pr.map === "assets") {
          const meta = assets.get(pr.from)!;
          assets.delete(pr.from);
          assets.set(pr.to, { ...meta });
        } else {
          dirs.delete(pr.from);
          dirs.set(pr.to, true);
        }
      }
      retargetThreads(l.doc, textMoves, threadRanges);
      const main = getMainFile(l.doc);
      if (main === f || main.startsWith(f + "/")) getMeta(l.doc).set("mainFile", t + main.slice(f.length));
      return kind;
    });
    const sameDir = f.slice(0, f.lastIndexOf("/") + 1) === t.slice(0, t.lastIndexOf("/") + 1);
    this.recordActivity(projectId, { kind: "rename", actor, path: t, detail: `${sameDir ? "renamed" : "moved"}${moved === "dir" ? " folder" : ""} ${f} → ${t}` });
  }

  async remove(projectId: string, path: string, actor?: ClientIdentity) {
    const p = normalizePath(path);
    const removed = this.write(projectId, actor, (l) => {
      const kind = this.kindAt(l, p);
      if (!kind) throw new NotFoundError(`"${p}" not found`);
      if (kind === "file") getFiles(l.doc).delete(p);
      else if (kind === "asset") getAssets(l.doc).delete(p);
      else {
        const u = this.under(l, p);
        u.files.forEach((k) => getFiles(l.doc).delete(k));
        u.assets.forEach((k) => getAssets(l.doc).delete(k));
        u.dirs.forEach((k) => getDirs(l.doc).delete(k));
        getDirs(l.doc).delete(p);
      }
      return kind;
    });
    this.recordActivity(projectId, { kind: "delete", actor, path: p, ...(removed === "dir" ? { detail: `deleted folder ${p}` } : {}) });
  }

  async setMainFile(projectId: string, path: string) {
    const p = normalizePath(path);
    if (!isTypstPath(p)) throw new ValidationError("The main file must be a .typ file");
    this.write(projectId, undefined, (l) => {
      if (!(getFiles(l.doc).get(p) instanceof Y.Text)) throw new NotFoundError(`"${p}" not found`);
      getMeta(l.doc).set("mainFile", p);
    });
    this.docs.flushMeta();
  }

  async readAll(projectId: string) {
    return this.with(projectId, (l) => this.snapshot(l));
  }

  // ----------------------------------------------------------------- assets

  async putAsset(projectId: string, path: string, data: Uint8Array, mime?: string, actor?: ClientIdentity, opts?: { sha256?: string }): Promise<AssetMeta> {
    const p = normalizePath(path);
    if (isTextPath(p)) throw new ValidationError(`"${p}" has a text extension; write it as a text file instead of an asset`);
    const maxUpload = this.guard?.maxUploadBytes() ?? MAX_ASSET_BYTES;
    if (data.byteLength > maxUpload) throw new TooLargeError(`Assets are limited to ${Math.round(maxUpload / 1024 / 1024)} MiB`);
    if (!this.repo.exists(projectId)) throw new NotFoundError(`Project ${projectId} not found`);
    const hash = opts?.sha256 ?? new Bun.CryptoHasher("sha256").update(data).digest("hex");
    const generic = !mime || mime === "application/octet-stream" || mime === "application/x-www-form-urlencoded"; // curl/fetch defaults
    const type = !generic && /^[\w.+-]+\/[\w.+-]+$/.test(mime) ? mime : guessMime(p);
    const meta: AssetMeta = { hash, size: data.byteLength, mime: type, updatedAt: Date.now() };
    return this.withAsync(projectId, async (l) => {
      // pre-check so we do not upload for a doomed request
      const existing = getAssets(l.doc).get(p);
      if (!existing) this.assertFree(l, p);
      this.guard?.check({ kind: "asset", projectId, bytes: existing?.hash === hash ? 0 : data.byteLength, newFile: !existing }, actor);
      await this.blobs.put(blobKey(projectId, hash), data, type); // S3 first, then publish via the Y.Map
      this.blobIndex.get(projectId)?.keys?.add(hash);
      this.workspaces.noteUploaded(projectId, hash);
      this.agentWrite(l, actor, () => this.docs.transact(l, "server", actor, () => {
        if (!getAssets(l.doc).has(p)) this.assertFree(l, p);
        getAssets(l.doc).set(p, meta);
      }));
      this.recordActivity(projectId, { kind: "upload", actor, path: p, detail: `${existing ? "replaced" : "uploaded"} ${p} (${fmtSize(meta.size)})` });
      return meta;
    });
  }

  async getAsset(projectId: string, path: string, range?: { start: number; end: number }) {
    const p = normalizePath(path);
    const meta = this.with(projectId, (l) => getAssets(l.doc).get(p));
    if (!meta) return null;
    const body = await this.blobs.get(blobKey(projectId, meta.hash), range);
    if (!body) { log.warn("asset blob missing", { project: projectId, path: p, hash: meta.hash }); return null; }
    return { meta, body };
  }

  async getAssetMeta(projectId: string, path: string) {
    const p = normalizePath(path);
    return this.with(projectId, (l) => getAssets(l.doc).get(p) ?? null);
  }

  async getAssetBytes(projectId: string, path: string) {
    const p = normalizePath(path);
    const meta = this.with(projectId, (l) => getAssets(l.doc).get(p));
    return meta ? this.blobs.getBytes(blobKey(projectId, meta.hash)) : null;
  }

  /** Bytes of a blob by content hash, only if the live doc or a stored version of this project references it. */
  async getBlobByHash(projectId: string, hash: string) {
    if (!/^[0-9a-f]{64}$/.test(hash)) return null;
    this.requireProject(projectId);
    const live = this.with(projectId, (l) => [...getAssets(l.doc).values()].some((m) => m.hash === hash));
    if (!live && !this.versions.referencedHashes(projectId).has(hash)) return null;
    return this.blobs.get(blobKey(projectId, hash));
  }

  // --------------------------------------------------------------- versions

  private requireProject(id: string) {
    if (!this.repo.exists(id)) throw new NotFoundError(`Project ${id} not found`);
  }

  async listVersions(projectId: string): Promise<VersionSummary[]> {
    this.requireProject(projectId);
    return this.versions.list(projectId);
  }

  async getVersion(projectId: string, versionId: string): Promise<Version | null> {
    this.requireProject(projectId);
    return this.versions.get(projectId, versionId);
  }

  async createVersion(projectId: string, input: { label?: string; kind?: VersionSummary["kind"]; author?: ClientIdentity }) {
    if (!input.kind || input.kind === "manual") this.guard?.check({ kind: "version", projectId }, input.author); // import / system snapshots are never refused
    const v = this.with(projectId, (l) => this.versions.insert(projectId, { kind: input.kind ?? "manual", label: input.label?.slice(0, 200), author: input.author, snapshot: this.snapshot(l) }));
    if (v.kind === "import") this.activity.record({ projectId, kind: "import", actor: input.author ?? null, versionId: v.id, detail: v.label ?? "imported files" });
    else if (v.kind === "manual" || v.kind === "agent") this.activity.record({ projectId, kind: "version", actor: input.author ?? null, versionId: v.id, detail: v.label ? `saved version “${v.label}”` : "saved a version" });
    return v;
  }

  async restoreVersion(projectId: string, versionId: string, author?: ClientIdentity) {
    this.requireProject(projectId);
    const v = this.versions.get(projectId, versionId);
    if (!v) throw new NotFoundError(`Version ${versionId} not found`);
    const when = v.label ?? new Date(v.createdAt).toISOString().slice(0, 16).replace("T", " ");
    this.with(projectId, (l) => this.agentWrite(l, author, () => {
      this.versions.insert(projectId, { kind: "pre-restore", label: `Before restoring ${when}`, author, snapshot: this.snapshot(l) });
      this.docs.transact(l, "restore", author, () => this.applySnapshot(l, v));
    }));
    this.activity.record({ projectId, kind: "restore", actor: author ?? null, versionId: v.id, detail: `restored ${v.kind === "agent" ? `the state before ${v.author?.name ?? "an agent"} edited` : `version “${when}”`}` });
  }

  /**
   * Delete one stored version (owner/admin). Refused: an agent-session baseline younger than 7 days (the "undo what the agent did" feature
   * needs it) and any version younger than a minute (it is probably the restore point of what the user just did). Blobs that only this
   * version kept alive are deleted from S3 right away (the hourly GC grace period is for in-flight uploads, which cannot be involved here:
   * every candidate is checked against the live document and the remaining versions) and the project's usage is recomputed.
   */
  async deleteVersion(projectId: string, versionId: string, now = Date.now()): Promise<{ freedBytes: number; blobsRemoved: number }> {
    this.requireProject(projectId);
    const v = this.versions.get(projectId, versionId);
    if (!v) throw new NotFoundError(`Version ${versionId} not found`);
    const why = this.versionProtection(v, now);
    if (why) throw new ConflictError(why);
    return this.dropVersions(projectId, [versionId], now);
  }

  private versionProtection(v: { kind: VersionSummary["kind"]; createdAt: number }, now: number): string | null {
    if (now - v.createdAt < VERSION_MIN_AGE_MS) return "This version was just created; it can be deleted after a minute.";
    if (v.kind === "agent" && now - v.createdAt < AGENT_BASELINE_PROTECT_MS) return "This is the starting point of a recent agent session (kept for 7 days so its changes can be undone).";
    return null;
  }

  /**
   * Delete the versions older than `olderThanDays` except the newest `keepLast` (of all). Protected versions (see `deleteVersion`) are skipped.
   * `dryRun` only reports. Returns how many were (or would be) removed and the bytes the project's usage dropped by.
   */
  async pruneVersions(projectId: string, o: { keepLast: number; olderThanDays: number; dryRun?: boolean }, now = Date.now()): Promise<{ removed: number; kept: number; skipped: number; freedBytes: number; blobsRemoved: number; dryRun: boolean }> {
    this.requireProject(projectId);
    const all = this.versions.list(projectId); // newest first
    const cutoff = now - o.olderThanDays * 86_400_000;
    const drop: string[] = [];
    let skipped = 0;
    all.forEach((v, i) => {
      if (i < o.keepLast || v.createdAt >= cutoff) return;
      if (this.versionProtection(v, now)) { skipped++; return; }
      drop.push(v.id);
    });
    if (o.dryRun || !drop.length) return { removed: drop.length, kept: all.length - drop.length, skipped, freedBytes: 0, blobsRemoved: 0, dryRun: !!o.dryRun };
    const r = await this.dropVersions(projectId, drop, now);
    return { removed: drop.length, kept: all.length - drop.length, skipped, ...r, dryRun: false };
  }

  private async dropVersions(projectId: string, ids: string[], now: number) {
    const usageBefore = this.usage?.ensure(projectId).totalBytes ?? 0;
    const candidates = new Set<string>();
    for (const id of ids) for (const a of Object.values(this.versions.get(projectId, id)?.assets ?? {})) candidates.add(a.hash);
    this.versions.removeMany(projectId, ids); // fires the usage recompute
    this.agentChanges.prune(projectId);
    const keep = this.versions.referencedHashes(projectId);
    for (const h of this.agentChanges.referencedHashes(projectId)) keep.add(h);
    this.with(projectId, (l) => { for (const m of getAssets(l.doc).values()) keep.add(m.hash); });
    const orphaned = [...candidates].filter((h) => !keep.has(h)).map((h) => blobKey(projectId, h));
    let blobsRemoved = 0;
    for (let i = 0; i < orphaned.length; i += 100) {
      const batch = orphaned.slice(i, i + 100);
      try { await this.blobs.delete(batch); blobsRemoved += batch.length; } catch (e) { log.warn("version blob delete failed", { project: projectId, error: e }); }
    }
    if (blobsRemoved) this.blobIndex.delete(projectId);
    this.usage?.recompute(projectId); // (also repairs the cached version asset sizes)
    const usageAfter = this.usage?.get(projectId)?.totalBytes ?? 0;
    void now;
    return { freedBytes: Math.max(0, usageBefore - usageAfter), blobsRemoved };
  }

  /** Make the live doc equal to `s` in the current transaction (text via minimal diffs, to keep cursors). */
  private applySnapshot(l: LoadedDoc, s: Snapshot) {
    const files = getFiles(l.doc), assets = getAssets(l.doc);
    for (const k of [...files.keys()]) if (!(k in s.files)) files.delete(k);
    for (const k of [...assets.keys()]) if (!(k in s.assets)) assets.delete(k);
    for (const [p, content] of Object.entries(s.files)) {
      const cur = files.get(p);
      if (cur instanceof Y.Text) applyDiff(cur, content);
      else files.set(p, new Y.Text(content));
    }
    for (const [p, m] of Object.entries(s.assets)) {
      const cur = assets.get(p);
      if (!cur || cur.hash !== m.hash || cur.mime !== m.mime) assets.set(p, m);
    }
    getMeta(l.doc).set("mainFile", s.mainFile || DEFAULT_MAIN_FILE);
  }

  /** Snapshot an actively-edited project if it changed and the last version is ≥5 minutes old. */
  autoSnapshot(l: LoadedDoc, now = Date.now()) {
    try {
      this.docs.syncMeta(l);
      const p = this.repo.get(l.id);
      if (!p) return;
      const latest = this.versions.latest(l.id);
      const since = latest?.createdAt ?? p.createdAt;
      if (now - since < AUTO_SNAPSHOT_MS) return;
      if (Math.max(l.lastUpdateAt, p.updatedAt) <= Math.max(since, l.snapshotAt)) return;
      l.snapshotAt = now;
      const snap = this.snapshot(l);
      if (latest && snapshotHash(snap) === latest.contentHash) return;
      this.versions.insert(l.id, { kind: "auto", snapshot: snap, author: l.lastEditor }, now);
      if (this.versions.thin(l.id, now)) this.agentChanges.prune(l.id);
    } catch (e) {
      log.error("auto snapshot failed", { project: l.id, error: e });
    }
  }

  private beforeEvict(l: LoadedDoc) {
    this.autoSnapshot(l);
    const now = Date.now();
    if (now - (this.lastGc.get(l.id) ?? 0) < GC_EVERY_MS) return;
    this.lastGc.set(l.id, now);
    const keep = this.versions.referencedHashes(l.id);
    for (const h of this.agentChanges.referencedHashes(l.id)) keep.add(h);
    for (const m of getAssets(l.doc).values()) keep.add(m.hash);
    void this.gcBlobs(l.id, keep, now).catch((e) => log.warn("blob gc failed", { project: l.id, error: e }));
  }

  /** Delete blobs no version or asset references (and older than an hour, so in-flight uploads survive). */
  async gcBlobs(projectId: string, keep: Set<string>, now = Date.now(), minAgeMs = GC_MIN_AGE_MS) {
    const prefix = blobKey(projectId, "");
    const stale = (await this.blobs.list(prefix)).filter((b) => !keep.has(b.key.slice(prefix.length)) && now - b.lastModified >= minAgeMs).map((b) => b.key);
    let removed = 0;
    for (let i = 0; i < stale.length; i += 100) { // a failing batch must not abort the rest
      const batch = stale.slice(i, i + 100);
      try { await this.blobs.delete(batch); removed += batch.length; } catch (e) { log.warn("blob gc batch failed", { project: projectId, error: e }); }
    }
    if (removed) { this.blobIndex.delete(projectId); log.info("blob gc", { project: projectId, removed }); }
    return removed;
  }

  // ---------------------------------------------------------------- threads

  private threadInfo(l: LoadedDoc, t: CommentThread): ThreadInfo {
    let range: ThreadInfo["range"] = null;
    try {
      const r = resolveAnchor(l.doc, t.anchor);
      const text = getFiles(l.doc).get(t.anchor.file);
      if (r && text instanceof Y.Text) {
        const s = text.toString();
        range = { ...r, startLine: lineAt(s, r.from), endLine: lineAt(s, Math.max(r.from, r.to - 1)), text: s.slice(r.from, Math.min(r.to, r.from + 500)) };
      }
    } catch { /* malformed anchor */ }
    return { ...t, range, orphaned: isAnchorLost(l.doc, t) };
  }

  private thread(l: LoadedDoc, threadId: string): Y.Map<unknown> {
    const m = getThreads(l.doc).get(threadId);
    if (!(m instanceof Y.Map)) throw new NotFoundError(`Comment thread ${threadId} not found`);
    return m;
  }

  private commentText(text: string | undefined, required: boolean): string | undefined {
    const t = text?.trim();
    if (!t) { if (required) throw new ValidationError("Comment text must not be empty"); return undefined; }
    if (t.length > MAX_COMMENT_CHARS) throw new ValidationError(`Comments are limited to ${MAX_COMMENT_CHARS} characters`);
    return t;
  }

  async listThreads(projectId: string, opts: { file?: string; includeResolved?: boolean } = {}): Promise<ThreadInfo[]> {
    const file = opts.file ? normalizePath(opts.file) : undefined;
    return this.with(projectId, (l) => {
      const out: ThreadInfo[] = [];
      for (const [id, m] of getThreads(l.doc)) {
        if (!(m instanceof Y.Map)) continue;
        let t: CommentThread;
        try { t = readThread(id, m); } catch { continue; }
        if (!t.anchor || (file && t.anchor.file !== file) || (t.resolved && !opts.includeResolved)) continue;
        out.push(this.threadInfo(l, t));
      }
      return out.sort((a, b) => a.createdAt - b.createdAt);
    });
  }

  async createThread(projectId: string, input: { kind: ThreadKind; file: string; from: number; to: number; text?: string; replacement?: string }, actor: ClientIdentity): Promise<ThreadInfo> {
    if (!["comment", "suggestion", "pin"].includes(input.kind)) throw new ValidationError(`Unknown thread kind "${input.kind}"`);
    const file = normalizePath(input.file);
    const text = this.commentText(input.text, input.kind === "comment");
    if (input.kind === "suggestion" && typeof input.replacement !== "string") throw new ValidationError("A suggestion needs a replacement text (\"\" deletes the range)");
    if (input.replacement !== undefined && utf8(input.replacement) > MAX_TEXT_BYTES) throw new TooLargeError("Replacement is too large");
    return this.with(projectId, (l) => {
      const t = getFiles(l.doc).get(file);
      if (!(t instanceof Y.Text)) throw new NotFoundError(`Text file "${file}" not found`);
      const len = t.length;
      const from = Math.trunc(input.from), to = input.kind === "pin" ? from : Math.trunc(input.to);
      if (!(from >= 0 && from <= to && to <= len)) throw new ValidationError(`Range ${input.from}-${input.to} is outside "${file}" (length ${len})`);
      const id = this.docs.transact(l, "server", actor, () => createThreadIn(l.doc, { kind: input.kind, file, from, to, author: actor, text, replacement: input.replacement }));
      return this.threadInfo(l, readThread(id, this.thread(l, id)));
    });
  }

  async replyThread(projectId: string, threadId: string, text: string, actor: ClientIdentity): Promise<ThreadInfo> {
    const body = this.commentText(text, true)!;
    return this.with(projectId, (l) => {
      const m = this.thread(l, threadId);
      this.docs.transact(l, "server", actor, () => addThreadMessage(l.doc, threadId, actor, body));
      return this.threadInfo(l, readThread(threadId, m));
    });
  }

  /** Replace the text of one message of a thread (sets `editedAt`). Authorization (own message only) is the caller's job. */
  async editThreadMessage(projectId: string, threadId: string, messageId: string, text: string, actor: ClientIdentity): Promise<ThreadInfo> {
    const body = this.commentText(text, true)!;
    return this.with(projectId, (l) => {
      const m = this.thread(l, threadId);
      if (!this.docs.transact(l, "server", actor, () => editThreadMessageIn(l.doc, threadId, messageId, body))) throw new NotFoundError(`Message ${messageId} not found`);
      return this.threadInfo(l, readThread(threadId, m));
    });
  }

  /** Remove one reply of a thread (never the root message: delete the thread instead). */
  async deleteThreadMessage(projectId: string, threadId: string, messageId: string, actor: ClientIdentity): Promise<ThreadInfo> {
    return this.with(projectId, (l) => {
      const m = this.thread(l, threadId);
      const msgs = m.get("messages") as Y.Array<{ id: string }> | undefined;
      const i = msgs?.toArray().findIndex((x) => x.id === messageId) ?? -1;
      if (!msgs || i < 0) throw new NotFoundError(`Message ${messageId} not found`);
      this.docs.transact(l, "server", actor, () => msgs.delete(i, 1));
      return this.threadInfo(l, readThread(threadId, m));
    });
  }

  /** Remove a whole thread with its messages. */
  async deleteThread(projectId: string, threadId: string, actor: ClientIdentity): Promise<void> {
    this.with(projectId, (l) => {
      this.thread(l, threadId);
      this.docs.transact(l, "server", actor, () => deleteThreadIn(l.doc, threadId));
    });
  }

  async resolveThread(projectId: string, threadId: string, resolved: boolean, actor: ClientIdentity): Promise<ThreadInfo> {
    return this.with(projectId, (l) => {
      const m = this.thread(l, threadId);
      if (((m.get("resolved") as boolean | undefined) ?? false) !== resolved) {
        this.docs.transact(l, "server", actor, () => setThreadResolved(l.doc, threadId, resolved, actor));
      }
      return this.threadInfo(l, readThread(threadId, m));
    });
  }

  async acceptSuggestion(projectId: string, threadId: string, actor: ClientIdentity): Promise<ThreadInfo> {
    return this.with(projectId, (l) => {
      const m = this.thread(l, threadId);
      const t = readThread(threadId, m);
      if (t.kind !== "suggestion") throw new ValidationError(`Thread ${threadId} is a ${t.kind}, not a suggestion`);
      if (t.suggestion?.status !== "open") throw new ConflictError(`Suggestion ${threadId} was already ${t.suggestion?.status ?? "closed"}`);
      const r = (() => { try { return resolveAnchor(l.doc, t.anchor); } catch { return null; } })();
      if (!r) throw new ConflictError(`The text suggestion ${threadId} refers to no longer exists`);
      const cur = (getFiles(l.doc).get(t.anchor.file) as Y.Text).toString();
      if (utf8(cur) - utf8(cur.slice(r.from, r.to)) + utf8(t.suggestion.replacement) > MAX_TEXT_BYTES) throw new TooLargeError("Resulting file would exceed the text size limit");
      this.agentWrite(l, actor, () => this.docs.transact(l, "server", actor, () => {
        if (!acceptSuggestionIn(l.doc, threadId)) throw new ConflictError(`Suggestion ${threadId} could not be applied`);
        m.set("resolvedBy", actor);
      }));
      return this.threadInfo(l, readThread(threadId, m));
    });
  }

  async rejectSuggestion(projectId: string, threadId: string, actor: ClientIdentity): Promise<ThreadInfo> {
    return this.with(projectId, (l) => {
      const m = this.thread(l, threadId);
      const t = readThread(threadId, m);
      if (t.kind !== "suggestion") throw new ValidationError(`Thread ${threadId} is a ${t.kind}, not a suggestion`);
      if (t.suggestion?.status !== "open") throw new ConflictError(`Suggestion ${threadId} was already ${t.suggestion?.status ?? "closed"}`);
      this.docs.transact(l, "server", actor, () => {
        m.set("suggestion", { ...t.suggestion!, status: "rejected" } satisfies SuggestionPayload);
        m.set("resolved", true);
        m.set("resolvedBy", actor);
      });
      return this.threadInfo(l, readThread(threadId, m));
    });
  }

  async reanchorThread(projectId: string, threadId: string, input: { file: string; from: number; to: number }, actor: ClientIdentity): Promise<ThreadInfo> {
    const file = normalizePath(input.file);
    return this.with(projectId, (l) => {
      const m = this.thread(l, threadId);
      const t = getFiles(l.doc).get(file);
      if (!(t instanceof Y.Text)) throw new NotFoundError(`Text file "${file}" not found`);
      const kind = m.get("kind");
      const from = Math.trunc(input.from), to = kind === "pin" ? from : Math.trunc(input.to);
      if (!(from >= 0 && from <= to && to <= t.length)) throw new ValidationError(`Range ${input.from}-${input.to} is outside "${file}" (length ${t.length})`);
      this.docs.transact(l, "server", actor, () => setThreadAnchor(l.doc, threadId, file, from, to));
      return this.threadInfo(l, readThread(threadId, m));
    });
  }

  // ---------------------------------------------------------- line editing

  private textAt(l: LoadedDoc, p: string): Y.Text {
    const t = getFiles(l.doc).get(p);
    if (!(t instanceof Y.Text)) throw new NotFoundError(`Text file "${p}" not found`);
    return t;
  }

  private sizeCheck(text: string) {
    if (utf8(text) > MAX_TEXT_BYTES) throw new TooLargeError("Resulting file would exceed the text size limit");
  }

  async replaceLines(projectId: string, path: string, input: { startLine: number; endLine: number; newText: string; expectedFirstLine?: string; expectedLastLine?: string }, actor?: ClientIdentity): Promise<LineEditResult> {
    const p = normalizePath(path);
    return this.write(projectId, actor, (l) => {
      const t = this.textAt(l, p);
      const cur = t.toString();
      const lines = cur.split("\n");
      checkRange(lines.length, input.startLine, input.endLine, p);
      const guard = (expected: string | undefined, n: number, which: string) => {
        if (expected === undefined) return;
        const actual = lines[n - 1]!.replace(/\r$/, "");
        if (actual.trim() !== expected.replace(/\r?\n$/, "").trim()) {
          throw new ConflictError(`${which} guard failed: line ${n} of ${p} is now ${JSON.stringify(actual.slice(0, 300))}, expected ${JSON.stringify(expected.slice(0, 300))}. The file changed since you read it; nothing was changed. Re-read the lines and retry.`);
        }
      };
      guard(input.expectedFirstLine, input.startLine, "expectedFirstLine");
      guard(input.expectedLastLine, input.endLine, "expectedLastLine");
      let next: string, startLine = input.startLine, endLine: number;
      if (input.newText === "") {
        const r = removalSpan(cur, input.startLine, input.endLine, false);
        next = cur.slice(0, r.from) + cur.slice(r.to);
        endLine = startLine - 1;
      } else {
        const body = input.newText.replace(/\r?\n$/, "");
        const r = contentSpan(cur, input.startLine, input.endLine);
        next = cur.slice(0, r.from) + body + cur.slice(r.to);
        endLine = startLine + body.split("\n").length - 1;
      }
      this.sizeCheck(next);
      this.guardText(l.id, utf8(next) - utf8(cur), false, actor);
      applyDiff(t, next);
      return { path: p, startLine, endLine, lineCount: next.split("\n").length };
    });
  }

  async insertText(projectId: string, path: string, input: LinePosition & { text: string }, actor?: ClientIdentity): Promise<LineEditResult> {
    const p = normalizePath(path);
    if (!input.text) throw new ValidationError("Nothing to insert (text is empty)");
    return this.write(projectId, actor, (l) => {
      const t = this.textAt(l, p);
      const cur = t.toString();
      const { offset, lineLevel } = resolveInsertOffset(cur, input, p);
      let insert = input.text, at = offset, body = input.text;
      if (lineLevel) {
        const ins = lineInsertion(cur, offset, input.text.replace(/\r?\n$/, ""), false);
        insert = ins.insert;
        at = offset + ins.blockOffset;
        body = ins.body;
      }
      this.sizeCheck(cur + insert);
      this.guardText(l.id, utf8(insert), false, actor);
      t.insert(offset, insert);
      const next = t.toString();
      const startLine = lineAt(next, at);
      return { path: p, startLine, endLine: lineAt(next, at + Math.max(0, body.length - 1)), lineCount: next.split("\n").length };
    });
  }

  async moveLines(projectId: string, input: { from: string; startLine: number; endLine: number; to: string; position: LinePosition; separate?: boolean }, actor?: ClientIdentity): Promise<MoveLinesResult> {
    const fromPath = normalizePath(input.from);
    const toPath = this.textPath(input.to);
    return this.write(projectId, actor, (l) => {
      const files = getFiles(l.doc);
      const src = this.textAt(l, fromPath);
      const srcText = src.toString();
      const srcLines = srcText.split("\n");
      checkRange(srcLines.length, input.startLine, input.endLine, fromPath);
      const same = fromPath === toPath;
      let tgt = same ? src : files.get(toPath);
      const created = !(tgt instanceof Y.Text);
      if (created) this.assertFree(l, toPath);
      const tgtText = created ? "" : (tgt as Y.Text).toString();

      const block = contentSpan(srcText, input.startLine, input.endLine);
      const blockText = srcText.slice(block.from, block.to);
      const rem = removalSpan(srcText, input.startLine, input.endLine, true);
      const k = resolveLine(tgtText, input.position, toPath);
      if (same && k >= input.startLine && k < input.endLine) throw new ValidationError(`The target position (after line ${k}) is inside the moved lines ${input.startLine}-${input.endLine}`);

      // Threads fully inside the block move with it; partial overlaps are reported.
      const inside: { id: string; rel: number; len: number; line: number }[] = [];
      const partial: string[] = [];
      for (const [id, m] of getThreads(l.doc)) {
        if (!(m instanceof Y.Map)) continue;
        let t: CommentThread;
        try { t = readThread(id, m); } catch { continue; }
        if (!t.anchor || t.anchor.file !== fromPath || isAnchorLost(l.doc, t)) continue;
        const r = resolveAnchor(l.doc, t.anchor)!;
        if (r.from >= block.from && r.to <= block.to && !(r.from === block.to && block.to > block.from && t.kind !== "pin")) {
          inside.push({ id, rel: r.from - block.from, len: r.to - r.from, line: lineAt(srcText, r.from) });
        } else if (r.from < block.to && r.to > block.from) partial.push(id);
      }

      // Insertion offset in the target text after the source block is removed.
      const st = lineStarts(tgtText);
      let ins = k < st.length ? st[k]! : tgtText.length;
      if (same) { if (ins >= rem.to) ins -= rem.to - rem.from; else if (ins > rem.from) ins = rem.from; }
      const afterRemoval = same ? srcText.slice(0, rem.from) + srcText.slice(rem.to) : tgtText;
      const plan = lineInsertion(afterRemoval, ins, blockText, input.separate ?? false);
      this.sizeCheck(afterRemoval.slice(0, ins) + plan.insert + afterRemoval.slice(ins));
      this.guardText(l.id, 0, created, actor); // a move keeps the size; a new target file counts against the file limit

      src.delete(rem.from, rem.to - rem.from);
      if (created) { tgt = new Y.Text(); files.set(toPath, tgt); }
      (tgt as Y.Text).insert(ins, plan.insert);
      const base = ins + plan.blockOffset;
      for (const c of inside) {
        const from = Math.max(0, Math.min(plan.body.length, c.rel - plan.dropped));
        const to = Math.min(plan.body.length, from + c.len);
        setThreadAnchor(l.doc, c.id, toPath, base + from, base + to);
      }
      const out = (tgt as Y.Text).toString();
      const startLine = lineAt(out, base);
      const lines = plan.body.split("\n").length;
      return {
        from: { path: fromPath, startLine: input.startLine, endLine: input.endLine },
        to: { path: toPath, startLine, endLine: startLine + lines - 1, lineCount: out.split("\n").length },
        lines,
        createdTarget: created,
        reanchored: inside.map((c) => ({ threadId: c.id, from: { file: fromPath, line: c.line }, to: { file: toPath, line: lineAt(out, base + Math.max(0, c.rel - plan.dropped)) } })),
        partial,
      };
    });
  }

  // ------------------------------------------------------ agent change log

  async listAgentSessions(projectId: string): Promise<AgentSessionSummary[]> {
    this.requireProject(projectId);
    return this.versions.list(projectId).filter((v) => v.kind === "agent")
      .map((v) => this.agentChanges.summarize(v, this.agentChanges.list(projectId, v.id)));
  }

  private requireSession(projectId: string, sessionId: string) {
    this.requireProject(projectId);
    const v = this.versions.list(projectId).find((x) => x.id === sessionId && x.kind === "agent");
    if (!v) throw new NotFoundError(`Agent session ${sessionId} not found`);
    return v;
  }

  async listAgentChanges(projectId: string, sessionId: string, opts: { after?: number } = {}): Promise<AgentChange[]> {
    this.requireSession(projectId, sessionId);
    return this.agentChanges.list(projectId, sessionId, opts.after ?? 0).map(publicChange);
  }

  async undoAgentChanges(projectId: string, sessionId: string, changeIds: number[] | "all", actor: ClientIdentity): Promise<AgentUndoResult> {
    this.requireSession(projectId, sessionId);
    const all = this.agentChanges.list(projectId, sessionId);
    const wanted = changeIds === "all" ? all : all.filter((c) => changeIds.includes(c.id));
    if (changeIds !== "all") {
      const missing = changeIds.filter((id) => !all.some((c) => c.id === id));
      if (missing.length) throw new NotFoundError(`No change ${missing.join(", ")} in session ${sessionId}`);
    }
    const res: AgentUndoResult = { reverted: [], partial: [], conflicts: [] };
    this.with(projectId, (l) => this.docs.transact(l, "server", actor, () => {
      const files = getFiles(l.doc), assets = getAssets(l.doc);
      const conflict = (c: (typeof all)[number], reason: string) => res.conflicts.push({ id: c.id, path: c.path, kind: c.kind, reason });
      const done = (c: (typeof all)[number]) => { res.reverted.push(c.id); this.agentChanges.remove(projectId, c.id); };
      for (const c of [...wanted].sort((a, b) => b.id - a.id)) {
        const text = files.get(c.path);
        switch (c.kind) {
          case "edit": {
            if (!(text instanceof Y.Text)) { conflict(c, "file no longer exists"); break; }
            const r = revertChanges(text.toString(), c.hunks ?? []);
            if (r.applied.length) applyDiff(text, r.text);
            if (!r.skipped.length) done(c);
            else if (!r.applied.length) conflict(c, `changed since (${r.skipped.map((x) => `line ${x.hunk.newStart}: ${x.reason}`).join("; ")})`);
            else {
              res.partial.push({ id: c.id, path: c.path, skipped: r.skipped.map((x) => ({ newStart: x.hunk.newStart, reason: x.reason })) });
              this.agentChanges.updateHunks(projectId, c, r.skipped.map((x) => x.hunk));
            }
            break;
          }
          case "create": {
            if (!(text instanceof Y.Text)) { done(c); break; } // already gone
            if (c.truncated || text.toString() !== c.content) { conflict(c, "file was changed after it was created; not deleted"); break; }
            files.delete(c.path);
            done(c);
            break;
          }
          case "delete": {
            if (text instanceof Y.Text || assets.has(c.path)) { conflict(c, "a file with that name exists again"); break; }
            if (c.truncated || c.content === undefined) { conflict(c, "content too large to restore from the log; restore the baseline version instead"); break; }
            files.set(c.path, new Y.Text(c.content));
            done(c);
            break;
          }
          case "move": {
            const from = c.fromPath!;
            if (files.has(from) || assets.has(from)) { conflict(c, `${from} exists again`); break; }
            if (text instanceof Y.Text) {
              const ranges = captureThreadRanges(l.doc, [c.path]);
              const content = text.toString();
              files.delete(c.path);
              files.set(from, new Y.Text(content));
              retargetThreads(l.doc, new Map([[c.path, from]]), ranges);
            } else if (assets.has(c.path)) {
              const m = assets.get(c.path)!;
              assets.delete(c.path);
              assets.set(from, { ...m });
            } else { conflict(c, "moved file no longer exists"); break; }
            done(c);
            break;
          }
          case "asset-put": {
            const cur = assets.get(c.path);
            if (!cur || cur.hash !== c.assetHash) { conflict(c, "asset was replaced or removed since"); break; }
            if (c.internal.previousAsset) assets.set(c.path, c.internal.previousAsset); else assets.delete(c.path);
            done(c);
            break;
          }
          case "asset-delete": {
            if (assets.has(c.path) || files.has(c.path)) { conflict(c, "a file with that name exists again"); break; }
            if (!c.internal.asset) { conflict(c, "asset metadata missing"); break; }
            assets.set(c.path, c.internal.asset);
            done(c);
            break;
          }
        }
      }
    }));
    res.reverted.sort((a, b) => a - b);
    return res;
  }

  // --------------------------------------------------------------- activity

  async listActivity(projectId: string, opts: { limit?: number; before?: number } = {}): Promise<ActivityEvent[]> {
    this.requireProject(projectId);
    return this.activity.list(projectId, opts);
  }

  subscribeActivity(projectId: string, listener: (e: ActivityEvent) => void): () => void {
    return this.activity.subscribe(projectId, listener);
  }

  // ------------------------------------------------------- sync + presence

  async acquireWorkspace(projectId: string): Promise<WorkspaceLease> {
    this.requireProject(projectId);
    return this.workspaces.acquire(projectId);
  }

  async subscribe(projectId: string, listener: (e: ChangeEvent) => void) {
    const l = this.docs.acquire(projectId);
    l.listeners.add(listener);
    let done = false;
    return () => { if (!done) { done = true; l.listeners.delete(listener); this.docs.release(l); } };
  }

  announcePresence(projectId: string, identity: ClientIdentity, opts?: { file?: string; ttlMs?: number }) {
    this.docs.announce(projectId, identity, opts);
  }
}
