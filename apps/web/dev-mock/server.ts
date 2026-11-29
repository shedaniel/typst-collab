/* THROWAWAY mock of apps/server for web development. See README.md. Not part of the product. */
import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as awarenessProtocol from "y-protocols/awareness";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import type { AssetMeta, ClientIdentity, ProjectSummary, TreeEntry, Version, VersionSummary } from "@typst-collab/shared";
import { guessMime, isTextPath, normalizePath, randomIdentity, getFiles, getAssets, getDirs, getMeta } from "@typst-collab/shared";
import { TEMPLATES } from "./templates";

const PORT = Number(process.env.PORT ?? 3000);

interface Project {
  summary: ProjectSummary;
  doc: Y.Doc;
  awareness: awarenessProtocol.Awareness;
  conns: Set<ServerWebSocket<{ room: string }>>;
  blobs: Map<string, Uint8Array>; // hash -> bytes
  versions: Version[];
}
type ServerWebSocket<T> = import("bun").ServerWebSocket<T>;

const projects = new Map<string, Project>();
const rid = () => Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
const sha = (b: Uint8Array) => new Bun.CryptoHasher("sha256").update(b).digest("hex");

function identityFrom(req: Request): ClientIdentity {
  const g = (h: string) => { const v = req.headers.get(h); return v ? decodeURIComponent(v) : undefined; };
  return { name: g("x-collab-name") ?? "Someone", icon: g("x-collab-icon") ?? "otter", color: g("x-collab-color") ?? "#2563eb", ip: "127.0.0.1", kind: "human" };
}

function createProject(name: string, templateId?: string, creator?: ClientIdentity): Project {
  const id = rid();
  const doc = new Y.Doc();
  const tpl = TEMPLATES.find((t) => t.id === templateId) ?? TEMPLATES[0]!;
  doc.transact(() => {
    for (const [p, c] of Object.entries(tpl.files)) { const t = new Y.Text(); t.insert(0, c); getFiles(doc).set(p, t); }
    getMeta(doc).set("mainFile", "main.typ");
    getMeta(doc).set("name", name);
  });
  const now = Date.now();
  const awareness = new awarenessProtocol.Awareness(doc);
  awareness.setLocalState(null);
  const p: Project = { summary: { id, name, createdAt: now, updatedAt: now, mainFile: "main.typ", fileCount: Object.keys(tpl.files).length, lastEditor: creator ?? null }, doc, awareness, conns: new Set(), blobs: new Map(), versions: [] };
  doc.on("update", () => { p.summary.updatedAt = Date.now(); p.summary.fileCount = getFiles(doc).size + getAssets(doc).size; });
  projects.set(id, p);
  return p;
}

// ---- seed
const seed = createProject("Welcome to Typst Collab", "article");
seed.summary.updatedAt -= 3_600_000;
createProject("Quarterly report", "report").summary.updatedAt -= 86_400_000;
createProject("Résumé", "cv").summary.updatedAt -= 5 * 86_400_000;

// ---- helpers
const json = (data: unknown, status = 200) => Response.json(data, { status });
const err = (status: number, code: string, message: string) => json({ error: { code, message } }, status);

function treeOf(p: Project): TreeEntry[] {
  const out: TreeEntry[] = [];
  getFiles(p.doc).forEach((t, path) => out.push({ path, type: "file", size: t.length }));
  getAssets(p.doc).forEach((m, path) => out.push({ path, type: "asset", size: m.size, mime: m.mime, updatedAt: m.updatedAt }));
  getDirs(p.doc).forEach((_, path) => out.push({ path, type: "dir" }));
  return out;
}

function snapshot(p: Project, label: string | null, kind: VersionSummary["kind"], author?: ClientIdentity): Version {
  const files: Record<string, string> = {};
  getFiles(p.doc).forEach((t, path) => (files[path] = t.toString()));
  const assets: Record<string, AssetMeta> = {};
  getAssets(p.doc).forEach((m, path) => (assets[path] = m));
  const v: Version = {
    id: rid(), projectId: p.summary.id, createdAt: Date.now(), label, kind, fileCount: Object.keys(files).length, assetCount: Object.keys(assets).length,
    textBytes: Object.values(files).reduce((n, s) => n + s.length, 0), author: author ?? null, files, assets, mainFile: String(getMeta(p.doc).get("mainFile") ?? "main.typ"),
  };
  p.versions.unshift(v);
  return v;
}

function setText(p: Project, path: string, content: string) {
  const files = getFiles(p.doc);
  p.doc.transact(() => {
    let t = files.get(path);
    if (!t) { t = new Y.Text(); files.set(path, t); }
    t.delete(0, t.length);
    t.insert(0, content);
  }, "server");
}

function movePath(p: Project, from: string, to: string) {
  const files = getFiles(p.doc), assets = getAssets(p.doc), dirs = getDirs(p.doc);
  p.doc.transact(() => {
    const re = (x: string) => (x === from ? to : x.startsWith(from + "/") ? to + x.slice(from.length) : null);
    for (const [path, t] of [...files.entries()]) { const n = re(path); if (n) { const c = new Y.Text(); c.insert(0, t.toString()); files.delete(path); files.set(n, c); } }
    for (const [path, m] of [...assets.entries()]) { const n = re(path); if (n) { assets.delete(path); assets.set(n, m); } }
    for (const path of [...dirs.keys()]) { const n = re(path); if (n) { dirs.delete(path); dirs.set(n, true); } }
    if (getMeta(p.doc).get("mainFile") === from) getMeta(p.doc).set("mainFile", to);
  }, "server");
}

function removePath(p: Project, path: string) {
  const under = (x: string) => x === path || x.startsWith(path + "/");
  p.doc.transact(() => {
    for (const k of [...getFiles(p.doc).keys()]) if (under(k)) getFiles(p.doc).delete(k);
    for (const k of [...getAssets(p.doc).keys()]) if (under(k)) getAssets(p.doc).delete(k);
    for (const k of [...getDirs(p.doc).keys()]) if (under(k)) getDirs(p.doc).delete(k);
  }, "server");
}

async function exportPdf(p: Project): Promise<Response> {
  const dir = await mkdtemp(join(tmpdir(), "tc-mock-"));
  try {
    for (const [path, t] of getFiles(p.doc)) { await mkdir(dirname(join(dir, path)), { recursive: true }); await writeFile(join(dir, path), t.toString()); }
    for (const [path, m] of getAssets(p.doc)) { const b = p.blobs.get(m.hash); if (b) { await mkdir(dirname(join(dir, path)), { recursive: true }); await writeFile(join(dir, path), b); } }
    const main = String(getMeta(p.doc).get("mainFile") ?? "main.typ");
    const proc = Bun.spawn(["typst", "compile", "--font-path", join(dir, "fonts"), main, "out.pdf"], { cwd: dir, stderr: "pipe" });
    const code = await proc.exited;
    if (code !== 0) return err(422, "compile_failed", await new Response(proc.stderr).text());
    return new Response(Bun.file(join(dir, "out.pdf")).stream(), { headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${p.summary.name}.pdf"` } });
  } finally { setTimeout(() => rm(dir, { recursive: true, force: true }), 5000); }
}

// ---- y-websocket protocol
const MSG_SYNC = 0, MSG_AWARENESS = 1;
function send(ws: ServerWebSocket<{ room: string }>, buf: Uint8Array) { try { ws.send(buf); } catch { /* closed */ } }

function wire(p: Project) {
  p.doc.on("update", (update: Uint8Array) => {
    const e = encoding.createEncoder(); encoding.writeVarUint(e, MSG_SYNC); syncProtocol.writeUpdate(e, update);
    const m = encoding.toUint8Array(e); p.conns.forEach((c) => send(c, m));
  });
  p.awareness.on("update", ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }) => {
    const e = encoding.createEncoder(); encoding.writeVarUint(e, MSG_AWARENESS);
    encoding.writeVarUint8Array(e, awarenessProtocol.encodeAwarenessUpdate(p.awareness, [...added, ...updated, ...removed]));
    const m = encoding.toUint8Array(e); p.conns.forEach((c) => send(c, m));
  });
}
const wired = new WeakSet<Project>();
const controlled = new WeakMap<object, Set<number>>();

// ---- server
Bun.serve<{ room: string }>({
  port: PORT,
  async fetch(req, server) {
    const url = new URL(req.url);
    const path = url.pathname;
    const method = req.method;

    if (path.startsWith("/ws/yjs/")) {
      const room = path.slice("/ws/yjs/".length);
      if (!projects.has(room)) return err(404, "not_found", "No such project");
      return server.upgrade(req, { data: { room } }) ? undefined : err(400, "bad_request", "Upgrade failed");
    }
    if (path.startsWith("/ws/lsp/")) return err(501, "not_implemented", "LSP bridge is not part of the mock");
    if (!path.startsWith("/api/")) return err(404, "not_found", "mock only serves /api and /ws");

    try {
      if (path === "/api/health") return json({ ok: true, version: "mock" });
      if (path === "/api/session") {
        const id = randomIdentity();
        return json({ identity: { ...id, ip: `192.168.1.${20 + Math.floor(Math.random() * 200)}` } });
      }
      if (path === "/api/config") return json({ publicUrl: url.origin, mcpUrl: `${url.origin}/mcp`, version: "mock", typstVersion: "0.14.2" });
      if (path === "/api/templates") return json(TEMPLATES.map(({ files: _f, ...t }) => t));
      if (path.startsWith("/api/packages/")) {
        const upstream = path === "/api/packages/index.json" ? "https://packages.typst.org/preview/index.json" : `https://packages.typst.org/preview/${path.split("/").pop()}`;
        const r = await fetch(upstream);
        return new Response(r.body, { status: r.status, headers: { "Content-Type": r.headers.get("content-type") ?? "application/octet-stream" } });
      }

      if (path === "/api/projects" && method === "GET") return json([...projects.values()].map((p) => p.summary).sort((a, b) => b.updatedAt - a.updatedAt));
      if (path === "/api/projects" && method === "POST") {
        const b = (await req.json()) as { name?: string; templateId?: string };
        if (!b.name?.trim()) return err(400, "bad_request", "Name is required");
        return json(createProject(b.name.trim(), b.templateId, identityFrom(req)).summary, 201);
      }
      if (path === "/api/projects/import" && method === "POST") {
        const form = await req.formData();
        const file = form.get("file");
        if (!(file instanceof File)) return err(400, "bad_request", "Missing zip file");
        const { unzipSync } = await import("fflate");
        const entries = unzipSync(new Uint8Array(await file.arrayBuffer()));
        const p = createProject(String(form.get("name") || file.name.replace(/\.zip$/i, "")), "blank");
        removePath(p, "main.typ");
        for (const [name, bytes] of Object.entries(entries)) {
          if (name.endsWith("/")) continue;
          const np = normalizePath(name);
          if (isTextPath(np)) setText(p, np, new TextDecoder().decode(bytes));
          else { const h = sha(bytes); p.blobs.set(h, bytes); getAssets(p.doc).set(np, { hash: h, size: bytes.length, mime: guessMime(np), updatedAt: Date.now() }); }
        }
        return json(p.summary, 201);
      }

      const m = path.match(/^\/api\/projects\/([a-z0-9]+)(?:\/(.*))?$/);
      if (m) {
        const p = projects.get(m[1]!);
        if (!p) return err(404, "not_found", "Project not found");
        const rest = m[2] ?? "";
        const actor = identityFrom(req);
        if (rest === "") {
          if (method === "GET") return json(p.summary);
          if (method === "PATCH") {
            const b = (await req.json()) as { name?: string; mainFile?: string };
            if (b.name) { p.summary.name = b.name; getMeta(p.doc).set("name", b.name); }
            if (b.mainFile) { p.summary.mainFile = b.mainFile; getMeta(p.doc).set("mainFile", b.mainFile); }
            p.summary.updatedAt = Date.now();
            return json(p.summary);
          }
          if (method === "DELETE") { projects.delete(p.summary.id); p.conns.forEach((c) => c.close(1000, "deleted")); return new Response(null, { status: 204 }); }
        }
        if (rest === "tree") return json(treeOf(p));
        if (rest === "export.pdf") return exportPdf(p);
        if (rest === "check") return json({ ok: true, diagnostics: [], durationMs: 0 });
        if (rest === "export.zip") {
          const { zipSync } = await import("fflate");
          const out: Record<string, Uint8Array> = {};
          getFiles(p.doc).forEach((t, k) => (out[k] = new TextEncoder().encode(t.toString())));
          getAssets(p.doc).forEach((a, k) => { const b = p.blobs.get(a.hash); if (b) out[k] = b; });
          return new Response(zipSync(out), { headers: { "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="${p.summary.name}.zip"` } });
        }
        if (rest.startsWith("files/")) {
          const fp = normalizePath(decodeURIComponent(rest.slice(6)));
          if (method === "GET") { const t = getFiles(p.doc).get(fp); return t ? new Response(t.toString(), { headers: { "Content-Type": "text/plain; charset=utf-8" } }) : err(404, "not_found", "No such file"); }
          if (method === "PUT") { setText(p, fp, await req.text()); return new Response(null, { status: 204 }); }
          if (method === "DELETE") { removePath(p, fp); return new Response(null, { status: 204 }); }
        }
        if (rest.startsWith("assets/")) {
          const ap = normalizePath(decodeURIComponent(rest.slice(7)));
          if (method === "PUT") {
            const bytes = new Uint8Array(await req.arrayBuffer());
            const hash = sha(bytes);
            p.blobs.set(hash, bytes);
            const meta: AssetMeta = { hash, size: bytes.length, mime: req.headers.get("content-type") && req.headers.get("content-type") !== "application/octet-stream" ? req.headers.get("content-type")! : guessMime(ap), updatedAt: Date.now() };
            getAssets(p.doc).set(ap, meta);
            return json(meta);
          }
          if (method === "GET") {
            const meta = getAssets(p.doc).get(ap); const b = meta && p.blobs.get(meta.hash);
            if (!meta || !b) return err(404, "not_found", "No such asset");
            return new Response(b, { headers: { "Content-Type": meta.mime, ETag: `"${meta.hash}"`, "Cache-Control": "public, max-age=31536000, immutable" } });
          }
        }
        if (rest === "move" && method === "POST") {
          const b = (await req.json()) as { from: string; to: string };
          const to = normalizePath(b.to), from = normalizePath(b.from);
          if (treeOf(p).some((e) => e.path === to)) return err(409, "exists", `"${to}" already exists`);
          movePath(p, from, to); return new Response(null, { status: 204 });
        }
        if (rest === "dirs" && method === "POST") { const b = (await req.json()) as { path: string }; getDirs(p.doc).set(normalizePath(b.path), true); return new Response(null, { status: 204 }); }
        if (rest === "versions" && method === "GET") return json(p.versions.map(({ files: _f, assets: _a, mainFile: _m, ...s }) => s));
        if (rest === "versions" && method === "POST") {
          const b = (await req.json().catch(() => ({}))) as { label?: string };
          const { files: _f, assets: _a, mainFile: _m, ...s } = snapshot(p, b.label?.trim() || null, "manual", actor);
          return json(s, 201);
        }
        const vm = rest.match(/^versions\/([a-z0-9]+)(\/restore)?$/);
        if (vm) {
          const v = p.versions.find((x) => x.id === vm[1]);
          if (!v) return err(404, "not_found", "No such version");
          if (!vm[2]) return json(v);
          snapshot(p, "Before restore", "pre-restore", actor);
          p.doc.transact(() => {
            const files = getFiles(p.doc);
            for (const k of [...files.keys()]) if (!(k in v.files)) files.delete(k);
            for (const [k, c] of Object.entries(v.files)) setTextInTxn(files, k, c);
            const assets = getAssets(p.doc);
            for (const k of [...assets.keys()]) if (!(k in v.assets)) assets.delete(k);
            for (const [k, a] of Object.entries(v.assets)) assets.set(k, a);
            getMeta(p.doc).set("mainFile", v.mainFile);
          }, "restore");
          return new Response(null, { status: 204 });
        }
      }
      return err(404, "not_found", `No route for ${method} ${path}`);
    } catch (e) {
      return err(500, "internal", e instanceof Error ? e.message : String(e));
    }
  },
  websocket: {
    open(ws) {
      const p = projects.get(ws.data.room);
      if (!p) return ws.close(1008, "no such project");
      if (!wired.has(p)) { wired.add(p); wire(p); }
      ws.binaryType = "uint8array";
      p.conns.add(ws);
      controlled.set(ws, new Set());
      const e = encoding.createEncoder(); encoding.writeVarUint(e, MSG_SYNC); syncProtocol.writeSyncStep1(e, p.doc); send(ws, encoding.toUint8Array(e));
      const states = p.awareness.getStates();
      if (states.size) {
        const a = encoding.createEncoder(); encoding.writeVarUint(a, MSG_AWARENESS);
        encoding.writeVarUint8Array(a, awarenessProtocol.encodeAwarenessUpdate(p.awareness, [...states.keys()])); send(ws, encoding.toUint8Array(a));
      }
    },
    message(ws, data) {
      const p = projects.get(ws.data.room); if (!p) return;
      const dec = decoding.createDecoder(data instanceof Uint8Array ? data : new Uint8Array(data as ArrayBuffer));
      const type = decoding.readVarUint(dec);
      if (type === MSG_SYNC) {
        const e = encoding.createEncoder(); encoding.writeVarUint(e, MSG_SYNC);
        syncProtocol.readSyncMessage(dec, e, p.doc, ws);
        if (encoding.length(e) > 1) send(ws, encoding.toUint8Array(e));
      } else if (type === MSG_AWARENESS) {
        const update = decoding.readVarUint8Array(dec);
        // remember which client ids this socket controls so they are removed on close
        const d2 = decoding.createDecoder(update); const n = decoding.readVarUint(d2);
        for (let i = 0; i < n; i++) { const id = decoding.readVarUint(d2); decoding.readVarUint(d2); decoding.readVarString(d2); controlled.get(ws)?.add(id); }
        awarenessProtocol.applyAwarenessUpdate(p.awareness, update, ws);
      }
    },
    close(ws) {
      const p = projects.get(ws.data.room); if (!p) return;
      p.conns.delete(ws);
      awarenessProtocol.removeAwarenessStates(p.awareness, [...(controlled.get(ws) ?? [])], null);
    },
  },
});

function setTextInTxn(files: Y.Map<Y.Text>, path: string, content: string) {
  let t = files.get(path);
  if (!t) { t = new Y.Text(); files.set(path, t); }
  t.delete(0, t.length); t.insert(0, content);
}

console.log(`[dev-mock] listening on http://localhost:${PORT}`);
