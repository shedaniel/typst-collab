import { mkdir, rename, rm, rmdir, lstat } from "node:fs/promises";
import { chmodSync, mkdirSync, rmSync } from "node:fs";
import { createHmac, randomBytes } from "node:crypto";
import { dirname, join, resolve, sep } from "node:path";
import * as Y from "yjs";
import { getAssets, getDirs, getFiles, tryNormalizePath } from "@typst-collab/shared";
import type { WorkspaceLease } from "../context";
import type { BlobStore } from "./blobstore";
import type { DocManager, LoadedDoc } from "./docs";
import { log } from "./log";

interface Want { sig: string; blob?: string; write(dest: string): Promise<void> }

class MissingBlobError extends Error {}
const MISSING_RETRY_MS = 30_000; // do not hit S3 again for a known-missing blob on every sync
const WARN_EVERY_MS = 60_000;
const warnedAt = new Map<string, number>();
/** One warning per blob per minute, however many syncs/compiles run. */
function warnMissing(project: string, path: string, hash: string) {
  const key = `${project}/${hash}`, now = Date.now();
  if (now - (warnedAt.get(key) ?? 0) < WARN_EVERY_MS) return;
  if (warnedAt.size > 1000) warnedAt.clear();
  warnedAt.set(key, now);
  log.warn("asset blob missing from storage; skipping in workspace", { project, path, hash });
}

/** On-disk copy of one project, kept in sync with its live Y.Doc while at least one lease is held. */
class Workspace {
  readonly dir: string;
  refs = 0;
  linger?: ReturnType<typeof setTimeout>;
  private l!: LoadedDoc;
  private written = new Map<string, string>(); // relative path -> content signature
  private missingUntil = new Map<string, number>(); // blob hash -> retry time
  private dirty = false;
  private timer?: ReturnType<typeof setTimeout>;
  private chain: Promise<void> = Promise.resolve();
  private lastError: Error | null = null;
  private onUpdate = () => { this.dirty = true; this.schedule(); };

  constructor(readonly id: string, private root: string, private docs: DocManager, private blobs: BlobStore, private debounceMs: number, dirName: string) {
    this.dir = join(root, dirName);
  }

  async start() {
    this.l = this.docs.acquire(this.id);
    this.l.doc.on("update", this.onUpdate);
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    this.dirty = true;
    await this.flush().catch(() => {}); // per-file failures are logged and retried on the next sync
  }

  /** A blob was (re-)uploaded: forget that it was missing so the next sync materializes it. */
  clearMissing(hash: string) { this.missingUntil.delete(hash); }

  stop() {
    clearTimeout(this.timer);
    this.l.doc.off("update", this.onUpdate);
    this.docs.release(this.l);
    void this.chain.then(() => rm(this.dir, { recursive: true, force: true })).catch(() => {});
  }

  private schedule() {
    if (this.timer) return;
    this.timer = setTimeout(() => { this.timer = undefined; void this.sync(); }, this.debounceMs);
  }

  private sync() {
    this.dirty = false;
    return (this.chain = this.chain.then(() => this.syncOnce()));
  }

  async flush() {
    if (this.timer) { clearTimeout(this.timer); this.timer = undefined; }
    if (this.dirty) this.sync();
    await this.chain;
    if (this.lastError) throw this.lastError;
  }

  /** Absolute destination for a project path; null if it would escape the workspace. */
  private dest(rel: string): string | null {
    const p = resolve(this.dir, rel);
    return p.startsWith(this.dir + sep) ? p : null;
  }

  private desired(): Map<string, Want> {
    const want = new Map<string, Want>();
    const { doc } = this.l;
    const add = (path: string, w: Want) => {
      if (tryNormalizePath(path) !== path) { log.warn("workspace: skipping invalid path", { project: this.id, path }); return; }
      want.set(path, w);
    };
    for (const [path, t] of getFiles(doc)) {
      if (!(t instanceof Y.Text)) continue;
      const content = t.toString();
      add(path, { sig: `t${content.length}:${Bun.hash(content)}`, write: (d) => Bun.write(d, content).then(() => {}) });
    }
    for (const [path, m] of getAssets(doc)) {
      if (!m || typeof m.hash !== "string") continue;
      add(path, {
        sig: `a:${m.hash}`,
        blob: m.hash,
        write: async (d) => {
          const body = await this.blobs.get(`projects/${this.id}/blobs/${m.hash}`);
          if (!body) throw new MissingBlobError(path);
          const out = Bun.file(d).writer(); // (Bun.write(path, Response(stream)) can stall on some streams)
          try { for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) out.write(chunk); } finally { await out.end(); }
        },
      });
    }
    // a file cannot coexist with entries beneath it
    for (const p of [...want.keys()]) {
      for (let i = p.indexOf("/"); i > 0; i = p.indexOf("/", i + 1)) if (want.has(p.slice(0, i))) { want.delete(p.slice(0, i)); log.warn("workspace: file/dir clash", { project: this.id, path: p.slice(0, i) }); }
    }
    return want;
  }

  private async syncOnce() {
    this.lastError = null;
    try {
      const want = this.desired();
      for (const p of [...this.written.keys()]) {
        if (want.has(p)) continue;
        this.written.delete(p);
        const d = this.dest(p);
        if (!d) continue;
        await rm(d, { force: true, recursive: true });
        await this.pruneEmptyDirs(dirname(d));
      }
      const todo = [...want].filter(([p, w]) => this.written.get(p) !== w.sig);
      let next = 0;
      const worker = async () => {
        for (let i = next++; i < todo.length; i = next++) {
          const [p, w] = todo[i]!;
          try {
            if ((this.missingUntil.get(w.blob ?? "") ?? 0) > Date.now()) { await this.skipMissing(p, w, false); continue; }
            await this.writeFile(p, w);
            this.written.set(p, w.sig);
            this.missingUntil.delete(w.blob ?? "");
          } catch (e) {
            if (e instanceof MissingBlobError) { await this.skipMissing(p, w, true); continue; }
            this.lastError ??= e instanceof Error ? e : new Error(String(e));
            log.warn("workspace write failed", { project: this.id, path: p, error: e });
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, todo.length) }, worker));
      for (const d of getDirs(this.l.doc).keys()) {
        const abs = tryNormalizePath(d) === d ? this.dest(d) : null;
        if (abs) await mkdir(abs, { recursive: true }).catch(() => {});
      }
    } catch (e) {
      this.lastError = e instanceof Error ? e : new Error(String(e));
      log.error("workspace sync failed", { project: this.id, error: e });
    }
  }

  /** Missing blob: not an error. Leave the file absent (Typst then reports its normal "file not found") and retry later. */
  private async skipMissing(path: string, w: Want, fresh: boolean) {
    if (fresh) { this.missingUntil.set(w.blob!, Date.now() + MISSING_RETRY_MS); warnMissing(this.id, path, w.blob!); }
    if (this.written.delete(path)) { const d = this.dest(path); if (d) await rm(d, { force: true }).catch(() => {}); } // stale older content
  }

  private async writeFile(rel: string, w: Want) {
    const dest = this.dest(rel);
    if (!dest) throw new Error(`path escapes workspace: ${rel}`);
    await this.clearBlockers(rel);
    await mkdir(dirname(dest), { recursive: true });
    const tmp = join(this.root, ".tmp", crypto.randomUUID());
    try {
      await w.write(tmp);
      // rename() replaces an existing file atomically, so readers (typst, tinymist) never see the file missing.
      // Only a directory squatting on the path has to be removed first.
      const st = await lstat(dest).catch(() => null);
      if (st?.isDirectory()) await rm(dest, { recursive: true, force: true }).catch(() => {});
      await rename(tmp, dest);
    } catch (e) {
      await rm(tmp, { force: true }).catch(() => {});
      throw e;
    }
  }

  /** Remove regular files that sit where a parent directory is needed. */
  private async clearBlockers(rel: string) {
    const segs = rel.split("/");
    for (let i = 1; i < segs.length; i++) {
      const p = this.dest(segs.slice(0, i).join("/"));
      if (!p) return;
      const st = await lstat(p).catch(() => null);
      if (!st) return;
      if (!st.isDirectory()) { await rm(p, { force: true }); this.written.delete(segs.slice(0, i).join("/")); return; }
    }
  }

  private async pruneEmptyDirs(from: string) {
    for (let d = from; d.startsWith(this.dir + sep); d = dirname(d)) {
      try { await rmdir(d); } catch { return; }
    }
  }
}

/** Ref-counted workspace leases. Idle workspaces linger briefly (cheap re-acquire) before being deleted. */
export class WorkspaceManager {
  private spaces = new Map<string, Promise<Workspace>>();
  private live = new Map<string, Workspace>();

  /**
   * `secret`: server-side key for the directory names. A project's directory is `HMAC(secret, projectId)`, not the project id: the directory of
   * another project cannot be named (or guessed) by anyone who only knows ids, which is all a viewer or guest ever learns. Together with
   * mode 0700 and the fact that the workspace never creates symlinks, this is the second layer behind the language-server URI checks (a
   * tinymist document could otherwise try `#import "../<other project>/x.typ"`).
   */
  constructor(
    private root: string,
    private docs: DocManager,
    private blobs: BlobStore,
    private opts: { debounceMs?: number; lingerMs?: number } = {},
    private secret: Buffer = randomBytes(32),
  ) {
    rmSync(root, { recursive: true, force: true }); // stale state from a previous run
    mkdirSync(join(root, ".tmp"), { recursive: true, mode: 0o700 });
    chmodSync(root, 0o700);
    chmodSync(join(root, ".tmp"), 0o700);
  }

  /** The opaque directory name of a project's workspace (stable for the life of the secret). */
  dirNameOf(projectId: string): string {
    return `w${createHmac("sha256", this.secret).update(`workspace:${projectId}`).digest("hex").slice(0, 32)}`;
  }

  async acquire(projectId: string): Promise<WorkspaceLease> {
    let p = this.spaces.get(projectId);
    if (!p) {
      const ws = new Workspace(projectId, this.root, this.docs, this.blobs, this.opts.debounceMs ?? 100, this.dirNameOf(projectId));
      p = ws.start().then(() => { this.live.set(projectId, ws); return ws; });
      p.catch(() => { if (this.spaces.get(projectId) === p) this.spaces.delete(projectId); });
      this.spaces.set(projectId, p);
    }
    const ws = await p;
    clearTimeout(ws.linger);
    ws.refs++;
    await ws.flush().catch(() => {});
    let released = false;
    return {
      dir: ws.dir,
      flush: () => ws.flush(),
      release: () => { if (!released) { released = true; this.release(ws); } },
    };
  }

  private release(ws: Workspace) {
    if (--ws.refs > 0) return;
    ws.linger = setTimeout(() => this.drop(ws), this.opts.lingerMs ?? 5 * 60_000);
    ws.linger.unref?.();
  }

  private drop(ws: Workspace) {
    if (ws.refs > 0) return;
    ws.stop();
    this.live.delete(ws.id);
    this.spaces.delete(ws.id);
  }

  noteUploaded(projectId: string, hash: string) { this.live.get(projectId)?.clearMissing(hash); }

  /** Stop a project's workspace regardless of leases (project deleted). */
  closeProject(id: string) {
    const ws = this.live.get(id);
    if (ws) { clearTimeout(ws.linger); ws.refs = 0; this.drop(ws); }
  }

  closeAll() {
    for (const ws of [...this.live.values()]) { clearTimeout(ws.linger); ws.refs = 0; this.drop(ws); }
  }
}
