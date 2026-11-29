import type { Database } from "bun:sqlite";
import { customAlphabet } from "nanoid";
import * as Y from "yjs";
import {
  DEFAULT_MAIN_FILE, MAX_ASSET_BYTES, MAX_TEXT_BYTES, TEXT_EXTENSIONS, getAssets, getDirs, getFiles, getMainFile, getMeta,
  guessMime, isTextPath, isTypstPath, normalizePath,
  type AssetMeta, type ClientIdentity, type ProjectSummary, type TemplateSummary, type TreeEntry, type Version, type VersionSummary,
} from "@typst-collab/shared";
import type { AppConfig, ChangeEvent, ProjectStore, TextEdit, WorkspaceLease } from "../context";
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
const GC_EVERY_MS = 6 * 3_600_000;
const GC_MIN_AGE_MS = 3_600_000;
const blobKey = (projectId: string, hash: string) => `projects/${projectId}/blobs/${hash}`;
const utf8 = (s: string) => Buffer.byteLength(s);

export interface StoreOptions {
  config: Pick<AppConfig, "dataDir">;
  db: Database;
  blobs: BlobStore;
  templates?: Map<string, Template>;
  docs?: DocManagerOptions;
  workspace?: { debounceMs?: number; lingerMs?: number };
  /** Disable the background auto-snapshot timer (tests). */
  tickMs?: number;
}

function cleanName(name: unknown): string {
  // eslint-disable-next-line no-control-regex
  const n = typeof name === "string" ? name.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim() : "";
  if (!n) throw new ValidationError("Project name must not be empty");
  if (n.length > 120) throw new ValidationError("Project name is too long (max 120 characters)");
  return n;
}

const parents = (p: string) => { const out: string[] = []; for (let i = p.indexOf("/"); i > 0; i = p.indexOf("/", i + 1)) out.push(p.slice(0, i)); return out; };

type Kind = "file" | "asset" | "dir";

export class ProjectStoreImpl implements ProjectStore {
  readonly repo: ProjectsRepo;
  readonly docs: DocManager;
  readonly versions: VersionsRepo;
  readonly workspaces: WorkspaceManager;
  private templates: Map<string, Template>;
  private blobs: BlobStore;
  private lastGc = new Map<string, number>();
  private tick?: ReturnType<typeof setInterval>;

  constructor(o: StoreOptions) {
    this.blobs = o.blobs;
    this.repo = new ProjectsRepo(o.db);
    this.versions = new VersionsRepo(o.db);
    this.templates = o.templates ?? loadTemplates();
    this.docs = new DocManager(o.db, this.repo, { ...o.docs, beforeEvict: (l) => this.beforeEvict(l) });
    this.workspaces = new WorkspaceManager(`${o.config.dataDir}/workspaces`, this.docs, this.blobs, o.workspace);
    if (o.tickMs !== 0) {
      this.tick = setInterval(() => { for (const l of this.docs.loaded()) this.autoSnapshot(l); }, o.tickMs ?? 60_000);
      this.tick.unref?.();
    }
  }

  /** Flush Yjs state, stop timers and workspaces (graceful shutdown). */
  close() {
    clearInterval(this.tick);
    this.workspaces.closeAll();
    this.docs.shutdown();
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
    return this.with(id, (l) => this.docs.transact(l, "server", actor, () => fn(l)));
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

  async createProject(input: { name: string; templateId?: string; creator?: ClientIdentity }): Promise<ProjectSummary> {
    const name = cleanName(input.name);
    const tpl = this.templates.get(input.templateId || "blank");
    if (!tpl) throw new ValidationError(`Unknown template "${input.templateId}"`);
    const id = newProjectId();
    const now = Date.now();
    this.repo.insert({ id, name, createdAt: now, updatedAt: now, mainFile: tpl.mainFile, fileCount: Object.keys(tpl.files).length, lastEditor: input.creator ?? null });
    this.with(id, (l) => this.docs.transact(l, "server", input.creator, () => {
      const files = getFiles(l.doc);
      for (const [p, content] of Object.entries(tpl.files)) files.set(p, new Y.Text(content));
      getMeta(l.doc).set("mainFile", tpl.mainFile);
      getMeta(l.doc).set("name", name);
    }));
    this.docs.flushMeta();
    return this.repo.get(id)!;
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
    this.lastGc.delete(id);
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

  async tree(projectId: string): Promise<TreeEntry[]> {
    return this.with(projectId, (l) => {
      const out = new Map<string, TreeEntry>();
      const addDirs = (p: string) => { for (const d of parents(p)) out.set(d, { path: d, type: "dir" }); };
      for (const [path, t] of getFiles(l.doc)) {
        if (!(t instanceof Y.Text)) continue;
        addDirs(path);
        out.set(path, { path, type: "file", size: utf8(t.toString()), mime: guessMime(path) });
      }
      for (const [path, m] of getAssets(l.doc)) { addDirs(path); out.set(path, { path, type: "asset", size: m.size, mime: m.mime, updatedAt: m.updatedAt }); }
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
    this.write(projectId, actor, (l) => {
      const files = getFiles(l.doc);
      const existing = files.get(p);
      if (existing instanceof Y.Text) { applyDiff(existing, content); return; }
      this.assertFree(l, p);
      files.set(p, new Y.Text(content));
    });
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
    this.write(projectId, actor, (l) => {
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
      const main = getMainFile(l.doc);
      if (main === f || main.startsWith(f + "/")) getMeta(l.doc).set("mainFile", t + main.slice(f.length));
    });
  }

  async remove(projectId: string, path: string, actor?: ClientIdentity) {
    const p = normalizePath(path);
    this.write(projectId, actor, (l) => {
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
    });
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

  async putAsset(projectId: string, path: string, data: Uint8Array, mime?: string, actor?: ClientIdentity): Promise<AssetMeta> {
    const p = normalizePath(path);
    if (isTextPath(p)) throw new ValidationError(`"${p}" has a text extension; write it as a text file instead of an asset`);
    if (data.byteLength > MAX_ASSET_BYTES) throw new TooLargeError(`Assets are limited to ${MAX_ASSET_BYTES / 1024 / 1024} MiB`);
    if (!this.repo.exists(projectId)) throw new NotFoundError(`Project ${projectId} not found`);
    const hash = new Bun.CryptoHasher("sha256").update(data).digest("hex");
    const generic = !mime || mime === "application/octet-stream" || mime === "application/x-www-form-urlencoded"; // curl/fetch defaults
    const type = !generic && /^[\w.+-]+\/[\w.+-]+$/.test(mime) ? mime : guessMime(p);
    const meta: AssetMeta = { hash, size: data.byteLength, mime: type, updatedAt: Date.now() };
    return this.withAsync(projectId, async (l) => {
      // pre-check so we do not upload for a doomed request
      const existing = getAssets(l.doc).get(p);
      if (!existing) this.assertFree(l, p);
      await this.blobs.put(blobKey(projectId, hash), data, type); // S3 first, then publish via the Y.Map
      this.docs.transact(l, "server", actor, () => {
        if (!getAssets(l.doc).has(p)) this.assertFree(l, p);
        getAssets(l.doc).set(p, meta);
      });
      return meta;
    });
  }

  async getAsset(projectId: string, path: string, range?: { start: number; end: number }) {
    const p = normalizePath(path);
    const meta = this.with(projectId, (l) => getAssets(l.doc).get(p));
    if (!meta) return null;
    const body = await this.blobs.get(blobKey(projectId, meta.hash), range);
    if (!body) { log.error("asset blob missing", { project: projectId, path: p, hash: meta.hash }); return null; }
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
    return this.with(projectId, (l) => this.versions.insert(projectId, { kind: input.kind ?? "manual", label: input.label?.slice(0, 200), author: input.author, snapshot: this.snapshot(l) }));
  }

  async restoreVersion(projectId: string, versionId: string, author?: ClientIdentity) {
    this.requireProject(projectId);
    const v = this.versions.get(projectId, versionId);
    if (!v) throw new NotFoundError(`Version ${versionId} not found`);
    this.with(projectId, (l) => {
      this.versions.insert(projectId, {
        kind: "pre-restore",
        label: `Before restoring ${v.label ?? new Date(v.createdAt).toISOString().slice(0, 16).replace("T", " ")}`,
        author,
        snapshot: this.snapshot(l),
      });
      this.docs.transact(l, "restore", author, () => this.applySnapshot(l, v));
    });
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
      this.versions.thin(l.id, now);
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
    for (const m of getAssets(l.doc).values()) keep.add(m.hash);
    void this.gcBlobs(l.id, keep, now).catch((e) => log.warn("blob gc failed", { project: l.id, error: e }));
  }

  /** Delete blobs no version or asset references (and older than an hour, so in-flight uploads survive). */
  async gcBlobs(projectId: string, keep: Set<string>, now = Date.now(), minAgeMs = GC_MIN_AGE_MS) {
    const prefix = blobKey(projectId, "");
    const stale = (await this.blobs.list(prefix)).filter((b) => !keep.has(b.key.slice(prefix.length)) && now - b.lastModified >= minAgeMs).map((b) => b.key);
    if (stale.length) { await this.blobs.delete(stale); log.info("blob gc", { project: projectId, removed: stale.length }); }
    return stale.length;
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
