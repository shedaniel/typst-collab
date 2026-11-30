import { aiDetectInfo } from "../aidetect";
import type { Context, Hono } from "hono";
import { z } from "zod";
import { MAX_TEXT_BYTES, randomIdentity, roleAtLeast, type ProjectSummary, type SessionInfo } from "@typst-collab/shared";
import { authOf } from "../auth";
import { assertCanCreateProject } from "../auth/limits";
import type { AppContext } from "../context";
import type { ProjectStoreImpl } from "./store";
import { json, serverOf } from "./http";
import { AppError, AssetBlobMissingError, NotFoundError, TooLargeError, ValidationError } from "./errors";
import { exportZip, planZip, readZipAssets } from "./zip";
import { formFields, memorySource, scanMultipart, sliceSource, type ByteSource } from "./multipart";
import { spoolBody, sweepSpool } from "./spool";
import pkg from "../../package.json";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const VERSION: string = pkg.version;

/**
 * Read a request body of at most `max` bytes: `Content-Length` is checked first, and the real byte count again while streaming (a lying header
 * buys nothing). The body lands in ONE buffer (sized from Content-Length when it is plausible) instead of a chunk list that is concatenated
 * afterwards, which would hold the upload twice. `hasher` is fed while the bytes arrive, so e.g. an asset's sha256 costs no extra pass later.
 */
async function readBody(req: Request, max: number, what: string, tooLarge: () => Error = () => new TooLargeError(`${what} exceeds the ${Math.round(max / 1024 / 1024)} MiB limit`), hasher?: Bun.CryptoHasher): Promise<Uint8Array> {
  const declared = Number(req.headers.get("content-length"));
  if (declared > max) throw tooLarge();
  let buf = new Uint8Array(Number.isInteger(declared) && declared > 0 ? declared : 64 * 1024);
  let n = 0;
  if (req.body) {
    for await (const chunk of req.body as unknown as AsyncIterable<Uint8Array>) {
      if (n + chunk.byteLength > max) throw tooLarge();
      if (n + chunk.byteLength > buf.length) { // no / wrong Content-Length (chunked upload): grow geometrically, never beyond `max`
        const bigger = new Uint8Array(Math.min(max, Math.max(n + chunk.byteLength, buf.length * 2)));
        bigger.set(buf.subarray(0, n));
        buf = bigger;
      }
      buf.set(chunk, n);
      hasher?.update(chunk);
      n += chunk.byteLength;
    }
  }
  return n === buf.length ? buf : buf.length - n > 1024 * 1024 ? buf.slice(0, n) : buf.subarray(0, n);
}

/** Everything after `<prefix>` in the (still percent-encoded) request path, decoded. */
function tail(c: Context, prefix: string): string {
  const raw = c.req.path.slice(prefix.length);
  try { return decodeURIComponent(raw); } catch { throw new ValidationError("Malformed percent-encoding in path"); }
}

const ASSET_SANDBOX = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:";
/** Types that are safe to render inline from the app origin (they cannot run script there); everything else is forced to download. */
const INLINE_SAFE_MIME = /^(?:image\/(?:png|jpeg|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon)|application\/pdf|font\/|application\/(?:x-)?font-|audio\/|video\/)/;

/**
 * accounts mode: uploaded files must never run script in the app origin. The mime type is client-supplied, so anything outside the
 * inline-safe allowlist is served as an opaque download; SVG stays inline under the sandbox CSP (images cannot script anyway).
 */
function hardenAsset(headers: Headers, mime: string, path: string) {
  if (/^image\/svg\+xml/.test(mime)) { headers.set("content-security-policy", ASSET_SANDBOX); return; }
  if (INLINE_SAFE_MIME.test(mime)) return;
  headers.set("content-type", "application/octet-stream");
  headers.set("content-security-policy", ASSET_SANDBOX);
  headers.set("content-disposition", contentDisposition(path.split("/").pop()!));
}

const contentDisposition = (name: string, type = "attachment") => {
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
};
const slug = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-").trim().slice(0, 80) || "project";

/** Parse a single `bytes=a-b` range. null = ignore (serve whole), "unsat" = 416. */
export function parseRange(header: string | undefined, size: number): { start: number; end: number } | "unsat" | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? "");
  if (!m || (m[1] === "" && m[2] === "") || size === 0) return null;
  let start: number, end: number;
  if (m[1] === "") { const n = Number(m[2]); if (n === 0) return "unsat"; start = Math.max(size - n, 0); end = size - 1; }
  else { start = Number(m[1]); end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1); }
  return start >= size || start > end ? "unsat" : { start, end };
}

let typstVersion: Promise<string | null> | undefined;
const detectTypst = (bin: string) => (typstVersion ??= (async () => {
  try {
    const p = Bun.spawn([bin, "--version"], { stdout: "pipe", stderr: "ignore" });
    return /typst\s+(\S+)/.exec(await new Response(p.stdout).text())?.[1] ?? null;
  } catch { return null; }
})());

/** The id of the web build being served (`WEB_DIST_DIR/build-id.txt`), or null in dev / when absent. */
export function readBuildId(webDistDir: string | null): string | null {
  if (!webDistDir) return null;
  try { return readFileSync(join(webDistDir, "build-id.txt"), "utf8").trim() || null; } catch { return null; }
}

export function mountRest(app: Hono, ctx: AppContext, core: ProjectStoreImpl) {
  const { store, config } = ctx;
  const build = readBuildId(config.webDistDir); // read once: a redeploy restarts the server
  sweepSpool(config.dataDir);
  const docs = core.docs;
  const auth = authOf(ctx);
  const accounts = auth.mode === "accounts";
  const who = (c: Context) => ctx.identityFromRequest(c.req.raw, serverOf(c));
  /** Owner of projects created by this caller (accounts mode only). */
  const ownerOf = (c: Context) => (accounts ? c.get("principal").userId ?? null : null);
  /** accounts mode: add ownerId / ownerName / role to a project summary. */
  const view = <T extends ProjectSummary>(c: Context, p: T) => auth.decorate([p], c.get("principal"))[0]!;
  const origin = (c: Context) => {
    const h = c.req.raw.headers;
    const proto = h.get("x-forwarded-proto")?.split(",")[0]?.trim() || new URL(c.req.url).protocol.replace(":", "");
    const host = h.get("x-forwarded-host")?.split(",")[0]?.trim() || h.get("host") || new URL(c.req.url).host;
    return `${proto}://${host}`;
  };
  const P = "/api/projects/:id";
  const ok = (c: Context) => c.json({ ok: true });

  // ---- meta
  app.get("/api/health", (c) => c.json({ ok: true, version: VERSION, build }));
  app.get("/api/session", (c) => {
    // accounts mode: the identity is the account's (server-stamped); none mode: a fresh random one
    const identity = accounts ? who(c) : { ...randomIdentity(docs.connectedNames()), ip: who(c).ip };
    return c.json({ identity } satisfies SessionInfo);
  });
  app.get("/api/config", async (c) => {
    const base = config.publicUrl ?? origin(c);
    return c.json({ publicUrl: base, mcpUrl: `${base}/mcp`, version: VERSION, typstVersion: await detectTypst(config.typstBin), aiDetect: aiDetectInfo(config.aiDetect) });
  });

  // ---- projects
  app.get("/api/projects", async (c) => c.json(auth.visible(await store.listProjects(), c.get("principal"))));
  app.get("/api/templates", (c) => c.json(store.listTemplates()));
  app.post("/api/projects", async (c) => {
    const body = await json(c, z.object({ name: z.string(), templateId: z.string().optional() }));
    assertCanCreateProject(auth, c.get("principal"), { kind: "create" });
    return c.json(view(c, await store.createProject({ name: body.name, templateId: body.templateId, creator: who(c), ownerId: ownerOf(c) })), 201);
  });

  app.post("/api/projects/import", async (c) => {
    const principal = c.get("principal");
    assertCanCreateProject(auth, principal, { kind: "import" }); // project count and "storage is full" before anything is read
    const type = c.req.header("content-type") ?? "";
    const maxZip = config.runtime.maxZipMb * 1024 * 1024; // MAX_ZIP_MB
    const multipart = type.startsWith("multipart/form-data");
    // The body goes to a temp file, not memory (a 200 MB archive used to cost ~850 MB of RSS to import, 1.4 GB through the web UI's multipart form):
    // the ZIP is then read from disk in slices, twice. Pass 1 validates every limit and learns what is in it (text files in full, assets only
    // counted); pass 2 streams the assets into storage one at a time, so the archive is never held next to all of its inflated contents.
    const spool = await spoolBody(c.req.raw, maxZip + (multipart ? 1024 * 1024 : 0), () => new TooLargeError(`ZIP exceeds the ${config.runtime.maxZipMb} MiB limit`), config.dataDir);
    try {
      let zip: ByteSource = spool, name: string | undefined = multipart ? undefined : c.req.query("name");
      if (multipart) {
        const parts = scanMultipart(spool, type);
        const part = parts?.find((x) => x.name === "file" && x.filename !== undefined);
        if (part) {
          zip = sliceSource(spool, part.start, part.end);
          const given = formFields(spool, parts!).name;
          name = given?.trim() ? given : part.filename!.replace(/\.zip$/i, "");
        } else { // unusual encoding: the runtime's parser (buffers the whole thing; only reached for odd clients)
          const form = await new Response(Bun.file(spool.path), { headers: { "content-type": type } }).formData().catch(() => { throw new ValidationError("Malformed multipart body"); });
          const file = form.get("file");
          if (!(file instanceof File)) throw new ValidationError('Multipart field "file" (the ZIP) is required');
          zip = memorySource(new Uint8Array(await file.arrayBuffer()));
          const n = form.get("name");
          name = typeof n === "string" && n.trim() ? n : file.name.replace(/\.zip$/i, "");
        }
        if (zip.size > maxZip) throw new TooLargeError(`ZIP exceeds the ${config.runtime.maxZipMb} MiB limit`);
      }
      const limits = auth.limits.zipLimits(principal);
      const parsed = planZip(zip, limits);
      assertCanCreateProject(auth, principal, { kind: "import", bytes: parsed.totalBytes, fileCount: parsed.fileCount });
      const actor = who(c);
      const project = await store.createProject({ name: name?.trim() || "Imported project", creator: actor, ownerId: ownerOf(c) });
      try {
        const mainCandidates = Object.keys(parsed.files).filter((p) => p.endsWith(".typ"));
        await core.withoutActivity(project.id, async () => { // one "import" activity event instead of one per file
          for (const [path, text] of Object.entries(parsed.files)) await store.writeText(project.id, path, text, actor);
          if (!("main.typ" in parsed.files)) await store.remove(project.id, "main.typ", actor);
          for (const d of parsed.dirs) await store.createDir(project.id, d).catch(() => {});
          await readZipAssets(zip, parsed, (path, data, sha256) => store.putAsset(project.id, path, data, undefined, actor, { sha256 }).then(() => {}), limits);
        });
        const main = "main.typ" in parsed.files ? "main.typ" : mainCandidates.sort((a, b) => a.split("/").length - b.split("/").length || (a < b ? -1 : 1))[0];
        if (main) await store.setMainFile(project.id, main);
        await store.createVersion(project.id, { kind: "import", label: "Imported from ZIP", author: actor });
      } catch (e) {
        await store.deleteProject(project.id).catch(() => {});
        throw e;
      }
      return c.json({ ...view(c, (await store.getProject(project.id))!), skipped: parsed.skipped }, 201);
    } finally {
      spool.remove();
    }
  });

  app.get(P, async (c) => {
    const p = await store.getProject(c.req.param("id"));
    if (!p) throw new NotFoundError("Project not found");
    return c.json(view(c, p));
  });
  /** "Copy to my account" (files + assets + main file; no versions, comments, authorship). Owner/admin, or a member whose grant/link allows cloning; guests need an account. */
  app.post(`${P}/clone`, async (c) => {
    const id = c.req.param("id");
    const p = c.get("principal");
    const source = await store.getProject(id);
    if (!source) throw new NotFoundError("Project not found");
    if (accounts) {
      if (p.kind !== "user") throw new AppError(403, "account_required", "Sign in or register to copy this project to your account.");
      const allowed = roleAtLeast(auth.roleOf(p, id)?.role, "manager") || auth.access.memberAllowClone(id, p.userId!); // owners, admins and managers always
      if (!allowed) throw new AppError(403, "clone_not_allowed", "The owner has not allowed copying this project.");
    }
    const raw = await c.req.json().catch(() => ({}));
    const { name } = z.object({ name: z.string().max(120).optional() }).catch({}).parse(raw);
    const su = auth.limits.enforced() ? core.usage.ensure(id) : null;
    assertCanCreateProject(auth, p, { kind: "clone", fileCount: source.fileCount, bytes: su ? su.assetBytes + su.textBytes : undefined });
    const { project, skipped } = await core.cloneProject(id, { name: name?.trim() || `${source.name} (copy)`, ownerId: ownerOf(c), creator: who(c) });
    auth.audit.log({ kind: "project_clone", actorUserId: p.userId, ip: auth.clientIp(c.req.raw, serverOf(c)), target: id, detail: { to: project.id, skipped: skipped.length } });
    return c.json({ ...view(c, project), skipped }, 201);
  });
  app.patch(P, async (c) => {
    const id = c.req.param("id");
    const body = await json(c, z.object({ name: z.string().optional(), mainFile: z.string().optional() }));
    if (body.name === undefined && body.mainFile === undefined) throw new ValidationError("Nothing to update (expected name and/or mainFile)");
    if (body.mainFile !== undefined) await store.setMainFile(id, body.mainFile);
    if (body.name !== undefined) await store.renameProject(id, body.name);
    return c.json(view(c, (await store.getProject(id))!));
  });
  app.delete(P, async (c) => { await store.deleteProject(c.req.param("id")); return ok(c); });

  app.get(`${P}/export.zip`, async (c) => {
    const id = c.req.param("id");
    const project = await store.getProject(id);
    if (!project) throw new NotFoundError("Project not found");
    const all = await store.readAll(id);
    return new Response(exportZip(store, id, all), {
      headers: { "content-type": "application/zip", "content-disposition": contentDisposition(`${slug(project.name)}.zip`) },
    });
  });

  // ---- tree / files
  app.get(`${P}/tree`, async (c) => c.json(await store.tree(c.req.param("id"))));

  app.get(`${P}/files/*`, async (c) => {
    const id = c.req.param("id");
    const text = await store.readText(id, tail(c, `/api/projects/${id}/files/`));
    if (text === null) throw new NotFoundError("File not found");
    return c.body(text, 200, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
  });
  app.put(`${P}/files/*`, async (c) => {
    const id = c.req.param("id");
    const path = tail(c, `/api/projects/${id}/files/`);
    const bytes = await readBody(c.req.raw, MAX_TEXT_BYTES, "Text file");
    let text: string;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { throw new ValidationError("Body must be valid UTF-8 text"); }
    await store.writeText(id, path, text, who(c));
    return c.json({ ok: true, size: bytes.byteLength });
  });
  app.delete(`${P}/files/*`, async (c) => {
    const id = c.req.param("id");
    await store.remove(id, tail(c, `/api/projects/${id}/files/`), who(c));
    return ok(c);
  });

  app.post(`${P}/move`, async (c) => {
    const body = await json(c, z.object({ from: z.string(), to: z.string() }));
    await store.move(c.req.param("id"), body.from, body.to, who(c));
    return ok(c);
  });
  app.post(`${P}/dirs`, async (c) => {
    const body = await json(c, z.object({ path: z.string() }));
    await store.createDir(c.req.param("id"), body.path);
    return c.json({ ok: true }, 201);
  });

  // ---- assets
  app.put(`${P}/assets/*`, async (c) => {
    const id = c.req.param("id");
    const path = tail(c, `/api/projects/${id}/assets/`);
    const type = c.req.header("content-type") ?? "";
    // the budget: upload limit, what is left of the owner's storage, the project's size limit (and the file limit for a new path)
    const budget = auth.limits.uploadBudget(c.get("principal"), id, { newFile: !(await core.getAssetMeta(id, path)) });
    let data: Uint8Array, mime: string | undefined, sha256: string | undefined;
    if (type.startsWith("multipart/form-data")) {
      const raw = await readBody(c.req.raw, budget.maxBytes + 1024 * 1024, "Upload", budget.error); // + multipart framing; the file itself is checked below
      const part = scanMultipart(memorySource(raw), type)?.find((x) => x.name === "file" && x.filename !== undefined);
      if (part) { data = raw.subarray(part.start, part.end); mime = part.contentType || undefined; } // a view: no second copy of the upload
      else {
        const form = await new Response(raw, { headers: { "content-type": type } }).formData().catch(() => { throw new ValidationError("Malformed multipart body"); });
        const file = form.get("file");
        if (!(file instanceof File)) throw new ValidationError('Multipart field "file" is required');
        data = new Uint8Array(await file.arrayBuffer());
        mime = file.type || undefined;
      }
      if (data.byteLength > budget.maxBytes) throw budget.error();
    } else {
      const hasher = new Bun.CryptoHasher("sha256"); // hashed while the body streams in: no 100 MiB synchronous pass afterwards
      data = await readBody(c.req.raw, budget.maxBytes, "Asset", budget.error, hasher);
      sha256 = hasher.digest("hex");
      mime = type.split(";")[0]?.trim() || undefined;
    }
    return c.json(await store.putAsset(id, path, data, mime, who(c), sha256 ? { sha256 } : undefined));
  });

  app.get(`${P}/assets/*`, async (c) => {
    const id = c.req.param("id");
    const path = tail(c, `/api/projects/${id}/assets/`);
    const meta = await core.getAssetMeta(id, path);
    if (!meta) throw new NotFoundError("Asset not found");
    const etag = `"${meta.hash}"`;
    const headers = new Headers({
      "content-type": meta.mime,
      etag,
      "cache-control": "private, no-cache", // revalidate by ETag; bytes are content-addressed so 304s are cheap
      "accept-ranges": "bytes",
      "x-content-type-options": "nosniff",
      "last-modified": new Date(meta.updatedAt).toUTCString(),
    });
    if (/^(?:image\/svg\+xml|text\/html)/.test(meta.mime)) headers.set("content-security-policy", ASSET_SANDBOX);
    if (accounts) hardenAsset(headers, meta.mime, path);
    if (c.req.query("download") !== undefined) headers.set("content-disposition", contentDisposition(path.split("/").pop()!));
    if (c.req.header("if-none-match")?.split(",").some((t) => t.trim() === etag || t.trim() === `W/${etag}`)) return new Response(null, { status: 304, headers });

    const range = parseRange(c.req.header("range"), meta.size);
    if (range === "unsat") { headers.set("content-range", `bytes */${meta.size}`); return new Response(null, { status: 416, headers }); }
    const res = await store.getAsset(id, path, range ?? undefined);
    if (!res) throw new AssetBlobMissingError();
    if (range) {
      headers.set("content-range", `bytes ${range.start}-${range.end}/${meta.size}`);
      headers.set("content-length", String(range.end - range.start + 1));
      return new Response(res.body, { status: 206, headers });
    }
    headers.set("content-length", String(meta.size));
    return new Response(res.body, { status: 200, headers });
  });

  // content-addressed bytes of any asset the project or one of its versions references (version previews / diffs)
  app.get(`${P}/blobs/:hash`, async (c) => {
    const hash = c.req.param("hash");
    const etag = `"${hash}"`;
    const headers = new Headers({ "content-type": "application/octet-stream", etag, "cache-control": "private, max-age=31536000, immutable", "x-content-type-options": "nosniff" });
    if (c.req.header("if-none-match")?.split(",").some((t) => t.trim() === etag)) return new Response(null, { status: 304, headers });
    const body = await core.getBlobByHash(c.req.param("id"), hash);
    if (!body) throw new NotFoundError("Blob not found");
    return new Response(body, { status: 200, headers });
  });

  // ---- versions
  app.get(`${P}/versions`, async (c) => {
    const kind = c.req.query("kind"); // optional filter, e.g. ?kind=agent for agent-session baselines
    const all = await store.listVersions(c.req.param("id"));
    return c.json(kind ? all.filter((v) => v.kind === kind) : all);
  });
  app.post(`${P}/versions`, async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const { label } = z.object({ label: z.string().max(200).optional() }).catch({}).parse(body);
    return c.json(await store.createVersion(c.req.param("id"), { label, kind: "manual", author: who(c) }), 201);
  });
  app.get(`${P}/versions/:vid`, async (c) => {
    const v = await store.getVersion(c.req.param("id"), c.req.param("vid"));
    if (!v) throw new NotFoundError("Version not found");
    return c.json(v);
  });
  /** Free space: delete one version (owner/admin; rules in `ProjectStoreImpl.deleteVersion`), blobs only it kept alive are deleted at once. */
  app.delete(`${P}/versions/:vid`, async (c) => {
    const id = c.req.param("id"), vid = c.req.param("vid");
    const r = await core.deleteVersion(id, vid);
    if (accounts) auth.audit.log({ kind: "version_delete", actorUserId: c.get("principal").userId, ip: auth.clientIp(c.req.raw, serverOf(c)), target: id, detail: { versionId: vid, ...r } });
    return c.json({ ok: true, ...r });
  });
  /** `{ keepLast, olderThanDays, dryRun? }`: delete every unprotected version older than that except the newest `keepLast`. */
  app.post(`${P}/versions/prune`, async (c) => {
    const id = c.req.param("id");
    const body = await json(c, z.object({ keepLast: z.number().int().min(0).max(1000), olderThanDays: z.number().min(0).max(3650), dryRun: z.boolean().optional() }));
    const r = await core.pruneVersions(id, body);
    if (accounts && !r.dryRun) auth.audit.log({ kind: "version_prune", actorUserId: c.get("principal").userId, ip: auth.clientIp(c.req.raw, serverOf(c)), target: id, detail: { keepLast: body.keepLast, olderThanDays: body.olderThanDays, ...r } });
    return c.json(r);
  });
  app.post(`${P}/versions/:vid/restore`, async (c) => {
    await store.restoreVersion(c.req.param("id"), c.req.param("vid"), who(c));
    return ok(c);
  });
}
