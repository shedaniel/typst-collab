/**
 * In-memory `ProjectStore` for tests of compile / mcp / lsp. Workspaces are real temp directories that are
 * kept in sync synchronously with writes, so external tools (typst, tinymist) can read them.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname as pdirname, join } from "node:path";
import {
  guessMime, isTextPath, normalizePath,
  type ActivityEvent, type AssetMeta, type ClientIdentity, type ProjectSummary, type TemplateSummary, type TreeEntry, type Version, type VersionSummary,
} from "@typst-collab/shared";
import type { ChangeEvent, ProjectStore, TextEdit, ThreadInfo, WorkspaceLease } from "../../context";

export class FakeEditError extends Error {}

interface FakeProject {
  summary: ProjectSummary;
  files: Map<string, string>;
  assets: Map<string, { meta: AssetMeta; data: Uint8Array }>;
  dirs: Set<string>;
  versions: Version[];
  dir: string;
  listeners: Set<(e: ChangeEvent) => void>;
  /** Threads with plain index anchors (no Yjs here). */
  threads: Map<string, ThreadInfo>;
  activity: ActivityEvent[];
}

export interface FakeStore extends ProjectStore {
  /** Everything passed to `announcePresence`, in order. */
  presence: { projectId: string; identity: ClientIdentity; file?: string }[];
  /** Actors passed to mutating calls, in order. */
  actors: (ClientIdentity | undefined)[];
  /** Simulate an edit made by a human collaborator (emits change events like the real store). */
  externalWrite(projectId: string, path: string, content: string): void;
  dispose(): void;
}

const TEMPLATES: TemplateSummary[] = [{ id: "article", name: "Article", description: "Simple article", category: "article" }];
const TEMPLATE_FILES: Record<string, string> = {
  "main.typ": '#set page(width: 10cm, height: 6cm, margin: 1cm)\n= Hello\nThis is a template.\n',
};

export function createFakeStore(): FakeStore {
  const root = mkdtempSync(join(tmpdir(), "fake-store-"));
  const projects = new Map<string, FakeProject>();
  let counter = 0;

  const need = (id: string): FakeProject => {
    const p = projects.get(id);
    if (!p) throw new Error(`no such project: ${id}`);
    return p;
  };
  const emit = (p: FakeProject, e: ChangeEvent) => {
    p.summary.updatedAt = Date.now();
    p.summary.fileCount = p.files.size + p.assets.size;
    for (const l of p.listeners) l(e);
  };
  const disk = (p: FakeProject, path: string, data: string | Uint8Array) => {
    const full = join(p.dir, path);
    mkdirSync(pdirname(full), { recursive: true });
    writeFileSync(full, data);
  };
  const lineAt = (text: string, i: number) => text.slice(0, i).split("\n").length;
  const thread = (p: FakeProject, id: string): ThreadInfo => {
    const t = p.threads.get(id);
    if (!t) throw new Error(`Comment thread ${id} not found`);
    return t;
  };
  const withRange = (p: FakeProject, t: ThreadInfo): ThreadInfo => {
    const a = t.anchor.start as { index: number }, b = t.anchor.end as { index: number };
    const text = p.files.get(t.anchor.file);
    t.range = text === undefined ? null : { from: a.index, to: b.index, startLine: lineAt(text, a.index), endLine: lineAt(text, Math.max(a.index, b.index - 1)), text: text.slice(a.index, b.index) };
    return structuredClone(t);
  };
  const store: FakeStore = {
    presence: [],
    actors: [],

    async listProjects() {
      return [...projects.values()].map((p) => ({ ...p.summary })).sort((a, b) => b.updatedAt - a.updatedAt);
    },
    async getProject(id) {
      const p = projects.get(id);
      return p ? { ...p.summary } : null;
    },
    async createProject({ name, templateId, creator }) {
      const id = `proj${String(++counter).padStart(6, "0")}`;
      const dir = join(root, id);
      mkdirSync(dir, { recursive: true });
      const now = Date.now();
      const p: FakeProject = {
        summary: { id, name, createdAt: now, updatedAt: now, mainFile: "main.typ", fileCount: 0, lastEditor: creator ?? null },
        files: new Map(), assets: new Map(), dirs: new Set(), versions: [], dir, listeners: new Set(), threads: new Map(), activity: [],
      };
      projects.set(id, p);
      const files = templateId ? TEMPLATE_FILES : { "main.typ": "" };
      for (const [path, content] of Object.entries(files)) {
        p.files.set(path, content);
        disk(p, path, content);
      }
      p.summary.fileCount = p.files.size;
      return { ...p.summary };
    },
    async renameProject(id, name) {
      const p = need(id);
      p.summary.name = name;
      return { ...p.summary };
    },
    async deleteProject(id) {
      const p = need(id);
      rmSync(p.dir, { recursive: true, force: true });
      projects.delete(id);
    },
    listTemplates: () => TEMPLATES,

    async tree(id) {
      const p = need(id);
      const out: TreeEntry[] = [];
      for (const [path, text] of p.files) out.push({ path, type: "file", size: Buffer.byteLength(text) });
      for (const [path, a] of p.assets) out.push({ path, type: "asset", size: a.meta.size, mime: a.meta.mime });
      for (const path of p.dirs) out.push({ path, type: "dir" });
      return out.sort((a, b) => a.path.localeCompare(b.path));
    },
    async readText(id, path) {
      const p = need(id);
      path = normalizePath(path);
      if (p.assets.has(path)) throw new Error(`"${path}" is an asset`);
      return p.files.get(path) ?? null;
    },
    async writeText(id, path, content, actor) {
      const p = need(id);
      path = normalizePath(path);
      store.actors.push(actor);
      p.files.set(path, content);
      disk(p, path, content);
      emit(p, { kind: "text", path, origin: "server" });
    },
    async editText(id, path, edits: TextEdit[], actor) {
      const p = need(id);
      path = normalizePath(path);
      let text = p.files.get(path);
      if (text === undefined) throw new FakeEditError(`file not found: ${path}`);
      for (const e of edits) {
        const n = text.split(e.oldText).length - 1;
        if (n === 0) throw new FakeEditError("oldText not found");
        if (n > 1 && !e.replaceAll) throw new FakeEditError("oldText is ambiguous");
        text = e.replaceAll ? text.replaceAll(e.oldText, e.newText) : text.replace(e.oldText, () => e.newText);
      }
      await store.writeText(id, path, text, actor);
      return text;
    },
    async createDir(id, path) {
      const p = need(id);
      p.dirs.add(normalizePath(path));
      mkdirSync(join(p.dir, normalizePath(path)), { recursive: true });
      emit(p, { kind: "tree" });
    },
    async move(id, from, to, actor) {
      const p = need(id);
      from = normalizePath(from);
      to = normalizePath(to);
      store.actors.push(actor);
      const text = p.files.get(from);
      if (text === undefined) throw new Error(`not found: ${from}`);
      if (p.files.has(to)) throw new Error(`destination exists: ${to}`);
      p.files.delete(from);
      rmSync(join(p.dir, from), { force: true });
      p.files.set(to, text);
      disk(p, to, text);
      emit(p, { kind: "tree" });
    },
    async remove(id, path, actor) {
      const p = need(id);
      path = normalizePath(path);
      store.actors.push(actor);
      let hit = false;
      for (const k of [...p.files.keys()]) if (k === path || k.startsWith(`${path}/`)) (p.files.delete(k), (hit = true));
      for (const k of [...p.assets.keys()]) if (k === path || k.startsWith(`${path}/`)) (p.assets.delete(k), (hit = true));
      if (p.dirs.delete(path)) hit = true;
      if (!hit) throw new Error(`not found: ${path}`);
      rmSync(join(p.dir, path), { recursive: true, force: true });
      emit(p, { kind: "tree" });
    },
    async setMainFile(id, path) {
      need(id).summary.mainFile = normalizePath(path);
    },
    async readAll(id) {
      const p = need(id);
      return { mainFile: p.summary.mainFile, files: Object.fromEntries(p.files), assets: Object.fromEntries([...p.assets].map(([k, v]) => [k, v.meta])) };
    },

    async putAsset(id, path, data, mime, actor) {
      const p = need(id);
      path = normalizePath(path);
      if (isTextPath(path)) throw new Error(`"${path}" must be written as text`);
      store.actors.push(actor);
      const meta: AssetMeta = {
        hash: new Bun.CryptoHasher("sha256").update(data).digest("hex"), size: data.byteLength, mime: mime ?? guessMime(path), updatedAt: Date.now(),
      };
      p.assets.set(path, { meta, data });
      disk(p, path, data);
      emit(p, { kind: "asset", path });
      return meta;
    },
    async getAsset(id, path) {
      const a = need(id).assets.get(normalizePath(path));
      if (!a) return null;
      return { meta: a.meta, body: new Blob([a.data]).stream() as ReadableStream<Uint8Array> };
    },
    async getAssetBytes(id, path) {
      return need(id).assets.get(normalizePath(path))?.data ?? null;
    },

    async listVersions(id): Promise<VersionSummary[]> {
      return need(id).versions.map(({ files, assets, mainFile, ...s }) => s).reverse();
    },
    async getVersion(id, vid) {
      return need(id).versions.find((v) => v.id === vid) ?? null;
    },
    async createVersion(id, { label, kind, author }) {
      const p = need(id);
      const v: Version = {
        id: `v${p.versions.length + 1}`, projectId: id, createdAt: Date.now(), label: label ?? null, kind: kind ?? "manual",
        fileCount: p.files.size, assetCount: p.assets.size, textBytes: [...p.files.values()].reduce((n, t) => n + Buffer.byteLength(t), 0),
        author: author ?? null, files: Object.fromEntries(p.files), assets: Object.fromEntries([...p.assets].map(([k, a]) => [k, a.meta])),
        mainFile: p.summary.mainFile,
      };
      p.versions.push(v);
      const { files, assets, mainFile, ...summary } = v;
      return summary;
    },
    async restoreVersion(id, vid) {
      const p = need(id);
      const v = p.versions.find((x) => x.id === vid);
      if (!v) throw new Error(`no such version: ${vid}`);
      for (const k of [...p.files.keys()]) rmSync(join(p.dir, k), { force: true });
      p.files = new Map(Object.entries(v.files));
      for (const [k, t] of p.files) disk(p, k, t);
      emit(p, { kind: "tree" });
    },

    async acquireWorkspace(id): Promise<WorkspaceLease> {
      const p = need(id);
      if (!existsSync(p.dir)) throw new Error("project deleted");
      return { dir: p.dir, flush: async () => {}, release: () => {} };
    },
    async subscribe(id, listener) {
      const p = need(id);
      p.listeners.add(listener);
      return () => void p.listeners.delete(listener);
    },
    announcePresence(projectId, identity, opts) {
      store.presence.push({ projectId, identity, file: opts?.file });
    },

    async listThreads(id, opts) {
      const p = need(id);
      return [...p.threads.values()].filter((t) => (!opts?.file || t.anchor.file === opts.file) && (opts?.includeResolved || !t.resolved)).map((t) => withRange(p, t));
    },
    async createThread(id, input, actor) {
      const p = need(id);
      const text = p.files.get(input.file);
      if (text === undefined) throw new Error(`Text file "${input.file}" not found`);
      const to = input.kind === "pin" ? input.from : input.to;
      const tid = `t${p.threads.size + 1}`;
      const now = Date.now();
      p.threads.set(tid, {
        id: tid, kind: input.kind, createdAt: now, author: actor, resolved: false, range: null, orphaned: false,
        anchor: { file: input.file, start: { index: input.from }, end: { index: to }, quote: text.slice(input.from, to) },
        ...(input.kind === "suggestion" ? { suggestion: { replacement: input.replacement ?? "", status: "open" as const } } : {}),
        messages: input.text ? [{ id: `${tid}m1`, author: actor, text: input.text, createdAt: now }] : [],
      });
      return withRange(p, thread(p, tid));
    },
    async replyThread(id, tid, text, actor) {
      const p = need(id);
      const t = thread(p, tid);
      t.messages.push({ id: `${tid}m${t.messages.length + 1}`, author: actor, text, createdAt: Date.now() });
      return withRange(p, t);
    },
    async resolveThread(id, tid, resolved, actor) {
      const p = need(id);
      const t = thread(p, tid);
      t.resolved = resolved;
      t.resolvedBy = resolved ? actor : undefined;
      return withRange(p, t);
    },
    async acceptSuggestion(id, tid, actor) {
      const p = need(id);
      const t = thread(p, tid);
      if (t.kind !== "suggestion" || t.suggestion?.status !== "open") throw new Error("not an open suggestion");
      const text = p.files.get(t.anchor.file)!;
      const a = (t.anchor.start as { index: number }).index, b = (t.anchor.end as { index: number }).index;
      await store.writeText(id, t.anchor.file, text.slice(0, a) + t.suggestion.replacement + text.slice(b), actor);
      t.anchor.end = { index: a + t.suggestion.replacement.length };
      t.suggestion = { ...t.suggestion, status: "accepted" };
      t.resolved = true;
      t.resolvedBy = actor;
      return withRange(p, t);
    },
    async rejectSuggestion(id, tid, actor) {
      const p = need(id);
      const t = thread(p, tid);
      if (t.kind !== "suggestion" || t.suggestion?.status !== "open") throw new Error("not an open suggestion");
      t.suggestion = { ...t.suggestion, status: "rejected" };
      t.resolved = true;
      t.resolvedBy = actor;
      return withRange(p, t);
    },
    async reanchorThread(id, tid, input) {
      const p = need(id);
      const t = thread(p, tid);
      const text = p.files.get(input.file);
      if (text === undefined) throw new Error(`Text file "${input.file}" not found`);
      t.anchor = { file: input.file, start: { index: input.from }, end: { index: input.to }, quote: text.slice(input.from, input.to) };
      return withRange(p, t);
    },
    async replaceLines(id, path, input, actor) {
      const lines = (need(id).files.get(path) ?? "").split("\n");
      const body = input.newText === "" ? [] : input.newText.replace(/\n$/, "").split("\n");
      lines.splice(input.startLine - 1, input.endLine - input.startLine + 1, ...body);
      await store.writeText(id, path, lines.join("\n"), actor);
      return { path, startLine: input.startLine, endLine: input.startLine + body.length - 1, lineCount: lines.length };
    },
    async insertText(id, path, input, actor) {
      const lines = (need(id).files.get(path) ?? "").split("\n");
      const k = input.atStart ? 0 : input.atEnd ? lines.length : input.afterLine ?? (input.beforeLine ?? 1) - 1;
      const body = input.text.replace(/\n$/, "").split("\n");
      lines.splice(k, 0, ...body);
      await store.writeText(id, path, lines.join("\n"), actor);
      return { path, startLine: k + 1, endLine: k + body.length, lineCount: lines.length };
    },
    async listAgentSessions() {
      return [];
    },
    async listAgentChanges() {
      return [];
    },
    async undoAgentChanges() {
      return { reverted: [], partial: [], conflicts: [] };
    },
    async moveLines() {
      throw new Error("moveLines is not supported by the fake store");
    },
    async listActivity(id, opts) {
      const p = need(id);
      return p.activity.filter((e) => e.at < (opts?.before ?? Infinity)).slice(-(opts?.limit ?? 50)).reverse();
    },
    subscribeActivity() {
      return () => {};
    },

    externalWrite(id, path, content) {
      const p = need(id);
      p.files.set(path, content);
      disk(p, path, content);
      emit(p, { kind: "text", path, origin: "client" });
    },
    dispose() {
      rmSync(root, { recursive: true, force: true });
    },
  };
  return store;
}
